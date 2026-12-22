import Capacitor
import CoreLocation
import Foundation
import Network
import NetworkExtension
import Security
import UIKit

/// Wi-Fi status and credentials explicitly saved in this app on this iPhone.
@objc(HomeWifiPlugin)
public class HomeWifiPlugin: CAPPlugin, CAPBridgedPlugin, CLLocationManagerDelegate {
    public let identifier = "HomeWifiPlugin"
    public let jsName = "HomeWifi"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "current", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saved", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forget", returnType: CAPPluginReturnPromise)
    ]

    // Only access the monitor, pending calls and authorization state on main.
    private var monitor: NWPathMonitor?
    private var pending: [CAPPluginCall] = []
    private lazy var location = CLLocationManager()
    private var requestedAuthorization = false

    @objc func current(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.pending.append(call)
            if self.pending.count == 1 { self.checkWifi() }
        }
    }

    private func checkWifi() {
        let wifi = NWPathMonitor(requiredInterfaceType: .wifi)
        monitor = wifi
        wifi.pathUpdateHandler = { [weak self, weak wifi] path in
            guard let self, let wifi, self.monitor === wifi else { return }
            self.monitor = nil
            wifi.cancel()
            // A Go2 hotspot can have an IPv4 address without internet access.
            guard path.status == .satisfied || (try? RobotDiscoveryPlugin.wifiInterface()) != nil else {
                self.finish(connected: false)
                return
            }
            self.readName()
        }
        wifi.start(queue: .main)
    }

    private func readName() {
        let info = Bundle.main.infoDictionary
        guard info?["Go2WifiInfoEnabled"] as? String == "YES",
              let reason = info?["NSLocationWhenInUseUsageDescription"] as? String, !reason.isEmpty else {
            finish(connected: true)
            return
        }
        // iOS requires precise authorization to disclose the SSID. Never
        // request a location fix or start tracking the user's location.
        switch location.authorizationStatus {
        case .notDetermined where !requestedAuthorization && UIApplication.shared.applicationState == .active:
            requestedAuthorization = true
            location.delegate = self
            location.requestWhenInUseAuthorization()
        case .authorizedWhenInUse, .authorizedAlways:
            guard location.accuracyAuthorization == .fullAccuracy else { finish(connected: true); return }
            NEHotspotNetwork.fetchCurrent { [weak self] network in
                self?.finish(connected: true, ssid: network?.ssid ?? "")
            }
        default:
            finish(connected: true)
        }
    }

    public func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager.authorizationStatus != .notDetermined, manager.delegate != nil else { return }
        manager.delegate = nil
        checkWifi()
    }

    private func finish(connected: Bool, ssid: String = "") {
        let calls = pending
        pending.removeAll()
        for call in calls {
            call.resolve(["connected": connected, "ssid": ssid, "canReadName": !ssid.isEmpty])
        }
    }

    // Swift String equality normalizes Unicode. Network names are byte identifiers.
    private struct Entry: Codable {
        let ssid: String
        let password: String
        func matches(_ name: String) -> Bool { ssid.utf8.elementsEqual(name.utf8) }
    }
    private let work = DispatchQueue(label: "Go2Pocket.HomeWifi")
    private enum StorageError: Error { case unavailable }

    // The picker only needs names. Read one password after an exact selection.
    @objc func list(_ call: CAPPluginCall) {
        work.async {
            do {
                let names = try self.loadEntries().map(\.ssid)
                call.resolve(["ssids": names])
            } catch {
                call.reject("Unable to list saved networks. Unlock your iPhone and try again.")
            }
        }
    }

    @objc func saved(_ call: CAPPluginCall) {
        let ssid = call.getString("ssid")
        if call.options["ssid"] != nil && (ssid?.isEmpty ?? true) {
            call.resolve(["ssid": "", "password": ""])
            return
        }
        work.async {
            do {
                let entries = try self.loadEntries()
                let entry = entries.first { item in ssid.map { item.matches($0) } ?? true }
                call.resolve(["ssid": entry?.ssid ?? "", "password": entry?.password ?? ""])
            } catch {
                call.reject("Unable to read saved Wi-Fi details. Unlock your iPhone and try again.")
            }
        }
    }

    @objc func save(_ call: CAPPluginCall) {
        guard let ssid = call.getString("ssid"), let password = call.getString("password"),
              !ssid.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, ssid.utf8.count <= 32,
              (8...63).contains(password.utf8.count),
              !(ssid + password).utf8.contains(where: { $0 == 0 || $0 == 10 || $0 == 13 }) else {
            call.reject("Use a Wi-Fi name up to 32 bytes and a password of 8–63 bytes.")
            return
        }
        update(call, ssid: ssid, password: password)
    }

    @objc func forget(_ call: CAPPluginCall) {
        guard let ssid = call.getString("ssid"), !ssid.isEmpty else { call.resolve(); return }
        update(call, ssid: ssid, password: nil)
    }

    private func update(_ call: CAPPluginCall, ssid: String, password: String?) {
        work.async {
            do {
                var entries = try self.loadEntries()
                entries.removeAll { $0.matches(ssid) }
                if let password { entries.insert(Entry(ssid: ssid, password: password), at: 0) }
                try self.storeEntries(entries)
                call.resolve()
            } catch {
                call.reject("Unable to update saved Wi-Fi details. Unlock your iPhone and try again.")
            }
        }
    }

    private var query: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Bundle.main.bundleIdentifier ?? "Go2Pocket",
            kSecAttrAccount as String: "home-wifi-v1"
        ]
    }

    private func loadEntries() throws -> [Entry] {
        var lookup = query
        lookup[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(lookup as CFDictionary, &result)
        if status == errSecItemNotFound { return [] }
        guard status == errSecSuccess, let data = result as? Data else { throw StorageError.unavailable }
        return try JSONDecoder().decode([Entry].self, from: data)
    }

    private func storeEntries(_ entries: [Entry]) throws {
        if entries.isEmpty {
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw StorageError.unavailable }
            return
        }
        let attributes: [String: Any] = [
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            kSecValueData as String: try JSONEncoder().encode(entries)
        ]
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            let item = query.merging(attributes) { _, value in value }
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess else { throw StorageError.unavailable }
    }
}
