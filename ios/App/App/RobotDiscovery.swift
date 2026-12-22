import Foundation
import Capacitor
import Darwin

/// Unitree discovery query, sent to individual Wi-Fi subnet addresses.
/// Unicast avoids an Apple multicast entitlement. No Mac scanner is involved.
@objc(RobotDiscoveryPlugin)
public class RobotDiscoveryPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RobotDiscoveryPlugin"
    public let jsName = "RobotDiscovery"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "scan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wifiAddress", returnType: CAPPluginReturnPromise)
    ]
    private let work = DispatchQueue(label: "com.mzhou.go2pocket.discovery", qos: .userInitiated)

    @objc func scan(_ call: CAPPluginCall) {
        let sn = call.getString("sn") ?? ""
        let family = call.getString("family") ?? "Go2"
        let timeout = min(8000, max(1000, call.getInt("timeout") ?? 4000))
        work.async {
            do {
                let robots = try self.discover(sn: sn, family: family, timeout: timeout)
                DispatchQueue.main.async { call.resolve(["robots": robots]) }
            } catch {
                DispatchQueue.main.async { call.reject(error.localizedDescription) }
            }
        }
    }

    /// Check the Wi-Fi interface while switching networks, without sending a probe.
    @objc func wifiAddress(_ call: CAPPluginCall) {
        guard let wifi = try? Self.wifiInterface() else {
            call.resolve(["ip": "", "mask": ""])
            return
        }
        call.resolve(["ip": Self.dottedAddress(wifi.ip), "mask": Self.dottedAddress(wifi.mask)])
    }

    static func wifiInterface() throws -> (ip: UInt32, mask: UInt32, flags: UInt32) {
        var interfaces: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&interfaces) == 0 else { throw failure("Cannot inspect Wi-Fi interface") }
        defer { freeifaddrs(interfaces) }
        let active = UInt32(IFF_UP | IFF_RUNNING)
        var cursor = interfaces
        while let entry = cursor {
            defer { cursor = entry.pointee.ifa_next }
            guard String(cString: entry.pointee.ifa_name) == "en0",
                  entry.pointee.ifa_flags & active == active,
                  let address = entry.pointee.ifa_addr,
                  let maskPointer = entry.pointee.ifa_netmask,
                  address.pointee.sa_family == UInt8(AF_INET) else { continue }
            let addr = UnsafeRawPointer(address).assumingMemoryBound(to: sockaddr_in.self).pointee
            let mask = UnsafeRawPointer(maskPointer).assumingMemoryBound(to: sockaddr_in.self).pointee
            let ip = UInt32(bigEndian: addr.sin_addr.s_addr)
            guard ip >> 24 != 0, ip >> 24 != 127, ip >> 24 < 224, ip >> 16 != 0xa9fe else { continue }
            return (ip, UInt32(bigEndian: mask.sin_addr.s_addr), entry.pointee.ifa_flags)
        }
        throw failure("Connect iPhone to the same Wi-Fi as Go2, or enter the robot IP address manually.")
    }

    static func dottedAddress(_ ip: UInt32) -> String {
        "\((ip >> 24) & 255).\((ip >> 16) & 255).\((ip >> 8) & 255).\(ip & 255)"
    }

    private static func failure(_ message: String, _ code: Int32 = 0) -> NSError {
        let hint = code == EPERM || code == EACCES
            ? "Allow Go2 Pocket in Settings → Privacy & Security → Local Network, then try again."
            : message
        return NSError(domain: "Go2Discovery", code: Int(code), userInfo: [NSLocalizedDescriptionKey: hint])
    }

    private func address(_ ip: UInt32, port: UInt16) -> sockaddr_in {
        var value = sockaddr_in()
        value.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        value.sin_family = sa_family_t(AF_INET)
        value.sin_port = port.bigEndian
        value.sin_addr.s_addr = ip.bigEndian
        return value
    }

    private func discover(sn: String, family: String, timeout: Int) throws -> [[String: String]] {
        let wifi = try Self.wifiInterface()
        // Bound discovery to at most 1022 hosts; large networks retain manual-IP entry.
        let netmask = ~wifi.mask > 1023 ? 0xffffff00 : wifi.mask
        let network = wifi.ip & netmask
        let broadcast = network | ~netmask
        guard broadcast > network + 1 else { return [] }
        let targets = ((network+1)..<broadcast).filter { $0 != wifi.ip }
        let allowed = Set(targets)
        let socketFD = Darwin.socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)
        guard socketFD >= 0 else { throw Self.failure("Unable to start local network discovery.", errno) }
        defer { Darwin.close(socketFD) }
        var index = if_nametoindex("en0")
        guard index != 0, setsockopt(socketFD, IPPROTO_IP, IP_BOUND_IF, &index, socklen_t(MemoryLayout<UInt32>.size)) == 0
        else { throw Self.failure("Wi-Fi is unavailable. Rejoin the network and try again.", errno) }
        // The robot replies on port 10134 even when the query is sent to 10131.
        var listener = address(wifi.ip, port: 10134)
        let bound = withUnsafePointer(to: &listener) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(socketFD, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bound == 0 else {
            let code = errno
            throw Self.failure(code == EADDRINUSE ? "Discovery port 10134 is busy. Close other Go2 apps and try again."
                               : "Unable to listen for Go2 on this Wi-Fi. Rejoin Wi-Fi and try again.", code)
        }
        var query = ["name": "unitree_dapengche"]
        let generic = try JSONSerialization.data(withJSONObject: query)
        if !sn.isEmpty { query["sn"] = sn }
        let payload = try JSONSerialization.data(withJSONObject: query)
        // Some Go2 revisions only answer the generic question. Keep three passes
        // and interleave short batches with receives to avoid flooding the radio.
        let passes = [payload, family == "Go2" ? generic : payload, payload]
        let batch = 12
        let interval = Double(timeout) * 0.75 / Double(passes.count * ((targets.count + batch - 1) / batch))
        let start = DispatchTime.now().uptimeNanoseconds
        func elapsed() -> Double { Double(DispatchTime.now().uptimeNanoseconds - start) / 1_000_000 }
        var nextSend = 0.0
        var round = 0, offset = 0, sent = 0
        var sendError: Int32 = 0
        var replies: [UInt32: Set<String>] = [:]
        var buffer = [UInt8](repeating: 0, count: 8192)
        var descriptor = pollfd(fd: socketFD, events: Int16(POLLIN), revents: 0)
        while elapsed() < Double(timeout) {
            if round < passes.count && elapsed() >= nextSend {
                let end = min(offset + batch, targets.count)
                for ip in targets[offset..<end] {
                    var destination = address(ip, port: 10131)
                    let count = passes[round].withUnsafeBytes { bytes in
                        withUnsafePointer(to: &destination) { pointer in
                            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                                Darwin.sendto(socketFD, bytes.baseAddress, bytes.count, MSG_DONTWAIT, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                            }
                        }
                    }
                    if count > 0 { sent += 1 }
                    else { sendError = errno }
                }
                offset = end
                if end == targets.count { round += 1; offset = 0 }
                nextSend += interval
            }
            let wake = round < passes.count ? nextSend : Double(timeout)
            let ready = Darwin.poll(&descriptor, 1, Int32(max(0, wake - elapsed()).rounded(.up)))
            if ready == 0 || (ready < 0 && errno == EINTR) { continue }
            guard ready > 0 else { throw Self.failure("Wi-Fi changed. Try finding Go2 again.", errno) }
            var source = sockaddr_in()
            var length = socklen_t(MemoryLayout<sockaddr_in>.size)
            let count = buffer.withUnsafeMutableBytes { bytes in
                withUnsafeMutablePointer(to: &source) { pointer in
                    pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                        Darwin.recvfrom(socketFD, bytes.baseAddress, bytes.count, MSG_DONTWAIT, $0, &length)
                    }
                }
            }
            if count < 0 {
                if errno == EWOULDBLOCK || errno == EINTR { continue }
                throw Self.failure("Unable to receive Go2 replies. Check Wi-Fi and Local Network access.", errno)
            }
            // During handoff the JSON address may still describe the old hotspot.
            // Only use a LAN sender with a matching serial for that fallback.
            let ip = UInt32(bigEndian: source.sin_addr.s_addr)
            guard count > 0, allowed.contains(ip),
                  let object = try? JSONSerialization.jsonObject(with: Data(buffer.prefix(count))) as? [String: Any],
                  let robotSN = object["sn"] as? String, !robotSN.isEmpty,
                  robotSN == sn || object["ip"] as? String == Self.dottedAddress(ip) else { continue }
            if family == "Go2" && robotSN.hasPrefix("E") { continue }
            if family != "Go2" && robotSN.hasPrefix("B") { continue }
            replies[ip, default: []].insert(robotSN)
        }
        guard sent > 0 else {
            throw Self.failure("Could not send discovery requests. Check Wi-Fi and allow Local Network access for Go2 Pocket.", sendError)
        }
        var results: [[String: String]] = []
        var seen = Set<String>()
        for (ip, serials) in replies where sn.isEmpty || serials.contains(sn) {
            guard serials.count == 1, let serial = serials.first, seen.insert(serial).inserted else {
                throw Self.failure("Conflicting robot addresses found. Check Wi-Fi and try again.")
            }
            results.append(["sn": serial, "ip": Self.dottedAddress(ip)])
        }
        return results.sorted { ($0["ip"] ?? "") < ($1["ip"] ?? "") }
    }
}

class PocketViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(RobotDiscoveryPlugin())
        bridge?.registerPluginInstance(RobotSpeechPlugin())
        bridge?.registerPluginInstance(DogProfilesPlugin())
        bridge?.registerPluginInstance(HomeWifiPlugin())
        bridge?.registerPluginInstance(WifiCodePlugin())
        webView?.allowsBackForwardNavigationGestures = false
        webView?.scrollView.bounces = false
    }
}
