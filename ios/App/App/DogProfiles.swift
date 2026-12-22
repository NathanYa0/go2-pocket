import Capacitor
import Foundation
import Security
import CryptoKit

/// Named Go2 keys are provisioned separately from the app bundle. Only the
/// selected key crosses the bridge when a connection needs it.
@objc(DogProfilesPlugin)
public class DogProfilesPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "DogProfilesPlugin"
    public let jsName = "DogProfiles"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getKey", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "findWifi", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelWifi", returnType: CAPPluginReturnPromise)
    ]
    private let work = DispatchQueue(label: "Go2Pocket.DogProfiles")
    private var search: (id: String, task: Task<Void, Never>)?

    private struct Transfer: Decodable {
        struct Dog: Decodable {
            let name: String
            let key: String?
            let device: String?
        }
        let requestId: String
        let devicesOnly: Bool?
        let dogs: [Dog]
    }
    private struct Profile: Codable, Equatable {
        let id: String
        let name: String
        let key: String
        let device: String?
    }
    private enum ProfileError: Error { case invalidTransfer, storage }

    @objc func list(_ call: CAPPluginCall) {
        work.async {
            do {
                let dogs = try self.importOrLoad().map { dog in
                    var fields = ["id": dog.id, "name": dog.name]
                    fields["device"] = dog.device
                    return fields
                }
                call.resolve(["dogs": dogs])
            } catch {
                call.reject("Unable to load saved dogs. Unlock the iPhone and check the dog setup.")
            }
        }
    }

    @objc func getKey(_ call: CAPPluginCall) {
        let id = call.getString("id")
        work.async {
            guard let id = id, let profiles = try? self.loadProfiles(),
                  let dog = profiles.first(where: { $0.id == id }) else {
                call.reject("The selected dog key is unavailable.")
                return
            }
            call.resolve(["key": dog.key])
        }
    }

    // Only a named dog can use this fallback. Never send a key or a Wi-Fi
    // password. Only the IP whose Go2 greeting authenticates is returned.
    @objc func findWifi(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let phone = call.getString("phoneIp"),
              let token = call.getString("requestId"), !token.isEmpty else {
            call.reject("Select a saved dog and join home Wi-Fi first.")
            return
        }
        work.async {
            guard let profiles = try? self.loadProfiles(), let dog = profiles.first(where: { $0.id == id }),
                  let key = Go2WifiLookup.key(dog.key) else {
                call.reject("Unlock the iPhone and select your saved dog again.")
                return
            }
            guard profiles.filter({ $0.key == dog.key }).count == 1 else {
                call.reject("Multiple dogs have the same saved key. Check their profiles.")
                return
            }
            self.search?.task.cancel()
            let task = Task {
                let ip = await Go2WifiLookup.find(key: key, phone: phone)
                call.resolve(["ip": Task.isCancelled ? "" : ip])
            }
            // Only the serial queue owns the handle. Completed tasks release
            // their captures and are replaced by the next lookup.
            self.search = (token, task)
        }
    }

    @objc func cancelWifi(_ call: CAPPluginCall) {
        let token = call.getString("requestId")
        work.async {
            if self.search?.id == token {
                self.search?.task.cancel()
                self.search = nil
            }
            call.resolve()
        }
    }

    private func importOrLoad() throws -> [Profile] {
        let files = FileManager.default
        let source = files.temporaryDirectory.appendingPathComponent("go2-dogs.json")
        guard files.fileExists(atPath: source.path) else { return try loadProfiles() }
        let data = try? Data(contentsOf: source)
        try files.removeItem(at: source)
        guard let data = data else { throw ProfileError.invalidTransfer }
        let transfer = try JSONDecoder().decode(Transfer.self, from: data)
        guard UUID(uuidString: transfer.requestId) != nil else { throw ProfileError.invalidTransfer }
        let existing = try loadProfiles()
        // A queued label update may only describe the exact set of saved
        // dogs. It must never create profiles, replace keys, or remove a dog.
        if transfer.devicesOnly == true {
            guard existing.count == transfer.dogs.count,
                  Set(existing.map(\.name)) == Set(transfer.dogs.map(\.name)),
                  transfer.dogs.allSatisfy({ $0.key == nil }) else { return existing }
        }
        var seen = Set<String>()
        var devices = Set<String>()
        let updated = try transfer.dogs.map { dog -> Profile in
            let name = dog.name.trimmingCharacters(in: .whitespacesAndNewlines)
            let inputKey = transfer.devicesOnly == true ? existing.first { $0.name == name }?.key : dog.key
            guard !name.isEmpty, name.count <= 80, seen.insert(name.lowercased()).inserted,
                  let inputKey, inputKey.utf8.count == 32,
                  inputKey.allSatisfy({ $0.isASCII && $0.isHexDigit }) else {
                throw ProfileError.invalidTransfer
            }
            let device = dog.device?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let device = device {
                guard device.hasPrefix("Go2_"), (5...31).contains(device.utf8.count),
                      device.dropFirst(4).allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }),
                      devices.insert(device.lowercased()).inserted else { throw ProfileError.invalidTransfer }
            }
            let key = inputKey.lowercased()
            let id = existing.first { $0.name == name && $0.key == key }?.id ?? UUID().uuidString
            return Profile(id: id, name: name, key: key, device: device)
        }
        try saveProfiles(updated)
        guard try loadProfiles() == updated else { throw ProfileError.storage }
        let receipt = try JSONSerialization.data(withJSONObject: [
            "requestId": transfer.requestId, "count": updated.count, "deviceCount": devices.count
        ])
        try receipt.write(to: files.temporaryDirectory.appendingPathComponent("go2-dogs-receipt.json"), options: .atomic)
        return updated
    }

    // One generic-password item makes each replacement atomic, including clearing the list.
    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "Go2Pocket",
            kSecAttrAccount as String: "dog-profiles-v1"
        ]
    }

    private func loadProfiles() throws -> [Profile] {
        var lookup = query
        lookup[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let data = result as? Data else { throw ProfileError.storage }
        return try JSONDecoder().decode([Profile].self, from: data)
    }

    private func saveProfiles(_ dogs: [Profile]) throws {
        let attributes: [String: Any] = [
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            kSecValueData as String: try JSONEncoder().encode(dogs)
        ]
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            let item = query.merging(attributes) { _, new in new }
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw ProfileError.storage }
    }
}

/// For home Wi-Fi that drops Go2's UDP announcements. This asks for only the
/// standard, empty Go2 greeting on the current private Wi-Fi, with no login,
/// cookies, redirects, session offer or robot commands.
private final class Go2WifiLookup: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    static func key(_ hex: String) -> SymmetricKey? {
        guard hex.utf8.count == 32, hex.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { return nil }
        let bytes = stride(from: 0, to: 32, by: 2).compactMap { UInt8(hex.dropFirst($0).prefix(2), radix: 16) }
        guard bytes.count == 16 else { return nil }
        return SymmetricKey(data: Data(bytes))
    }

    // Same per-device greeting format as the WebRTC connector. Confirm
    // the complete authenticated payload before accepting an address.
    static func matches(_ body: Data, key: SymmetricKey) -> Bool {
        guard body.count <= 16384, let text = String(data: body, encoding: .utf8),
              let json = Data(base64Encoded: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let object = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
              object["data2"] as? Int == 3, let value = object["data1"] as? String,
              let bytes = Data(base64Encoded: value), bytes.count > 48 else { return false }
        do {
            let nonce = try AES.GCM.Nonce(data: bytes.dropLast(16).suffix(12))
            let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: bytes.dropLast(28), tag: bytes.suffix(16))
            let plain = try AES.GCM.open(box, using: key)
            return plain.count > 20 && String(data: plain, encoding: .utf8) != nil
        } catch { return false }
    }

    static func homeAddresses(ip: UInt32, mask: UInt32) -> [UInt32] {
        // Limit this one-time lookup to at most the iPhone's /24. On a
        // smaller Wi-Fi network respect its real subnet boundaries.
        guard ip >> 24 == 10 || ip >> 20 == 0xac1 || ip >> 16 == 0xc0a8 else { return [] }
        let localMask = max(mask, 0xffffff00)
        let base = ip & localMask
        let end = base | ~localMask
        guard end > base + 1 else { return [] }
        return ((base + 1)..<end).filter { $0 != ip && $0 != 0xc0a80c01 }
    }

    private static func greeting(_ ip: UInt32, session: URLSession, key: SymmetricKey) async -> String? {
        let address = RobotDiscoveryPlugin.dottedAddress(ip)
        guard !Task.isCancelled, let url = URL(string: "http://\(address):9991/con_notify") else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("0", forHTTPHeaderField: "Content-Length")
        do {
            let (body, response) = try await session.bytes(for: request)
            guard let http = response as? HTTPURLResponse, http.statusCode == 200,
                  http.url == url, http.expectedContentLength <= 16384 else { return nil }
            var data = Data()
            for try await byte in body {
                guard data.count < 16384, !Task.isCancelled else { return nil }
                data.append(byte)
            }
            return matches(data, key: key) ? address : nil
        } catch { return nil }
    }

    static func find(key: SymmetricKey, phone: String) async -> String {
        guard let wifi = try? RobotDiscoveryPlugin.wifiInterface(),
              RobotDiscoveryPlugin.dottedAddress(wifi.ip) == phone else { return "" }
        let hosts = homeAddresses(ip: wifi.ip, mask: wifi.mask)
        if hosts.isEmpty { return "" }
        let config = URLSessionConfiguration.ephemeral
        config.allowsCellularAccess = false
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForRequest = 1.25
        config.timeoutIntervalForResource = 1.6
        let session = URLSession(configuration: config, delegate: Go2WifiLookup(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        func sameNetwork() -> Bool {
            guard !Task.isCancelled, let now = try? RobotDiscoveryPlugin.wifiInterface() else { return false }
            return now.ip == wifi.ip && now.mask == wifi.mask
        }
        return await withTaskGroup(of: String?.self, returning: String.self) { group in
            var targets = hosts.makeIterator()
            for _ in 0..<16 {
                if let ip = targets.next() { group.addTask { await greeting(ip, session: session, key: key) } }
            }
            while let result = await group.next() {
                guard sameNetwork() else { group.cancelAll(); return "" }
                if let ip = result { group.cancelAll(); return ip }
                if let next = targets.next() { group.addTask { await greeting(next, session: session, key: key) } }
            }
            return ""
        }
    }
}
