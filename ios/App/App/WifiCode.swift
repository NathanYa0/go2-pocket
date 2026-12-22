import Capacitor
import ImageIO
import PhotosUI
import UniformTypeIdentifiers
import Vision

/// The system picker grants access only to the selected image. Neither the
/// photo nor the raw OCR or QR payload is saved or passed to the web view.
@objc(WifiCodePlugin)
public final class WifiCodePlugin: CAPPlugin, CAPBridgedPlugin, PHPickerViewControllerDelegate {
    public let identifier = "WifiCodePlugin"
    public let jsName = "WifiCode"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "choose", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "networks", returnType: CAPPluginReturnPromise)
    ]
    private enum Mode { case qr, networks }
    private var pending: (CAPPluginCall, Mode)?

    @objc func choose(_ call: CAPPluginCall) { presentPicker(call, .qr) }
    @objc func networks(_ call: CAPPluginCall) { presentPicker(call, .networks) }

    private func presentPicker(_ call: CAPPluginCall, _ mode: Mode) {
        DispatchQueue.main.async {
            guard self.pending == nil, let host = self.bridge?.viewController,
                  host.viewIfLoaded?.window != nil, host.presentedViewController == nil else {
                call.reject("Close the current screen and try choosing an image again.")
                return
            }
            var config = PHPickerConfiguration()
            config.filter = .images
            config.selectionLimit = 1
            let picker = PHPickerViewController(configuration: config)
            picker.modalPresentationStyle = .fullScreen
            picker.delegate = self
            self.pending = (call, mode)
            host.present(picker, animated: true)
        }
    }

    public func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        guard let (call, mode) = pending else { return }
        picker.delegate = nil
        picker.dismiss(animated: true)
        guard let result = results.first else {
            pending = nil
            if mode == .networks { call.resolve(["ssids": [String]()]) }
            else { call.resolve(["ssid": "", "password": ""]) }
            return
        }
        result.itemProvider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
            DispatchQueue.global(qos: .userInitiated).async {
                let result: [String: Any]? = autoreleasepool {
                    guard let image = data.flatMap(WifiCode.image) else { return nil }
                    switch mode {
                    case .qr: return WifiCode.read(image)
                    case .networks:
                        let names = WifiList.read(image)
                        return names.isEmpty ? nil : ["ssids": names]
                    }
                }
                DispatchQueue.main.async {
                    self.pending = nil
                    if let result { call.resolve(result) }
                    else if mode == .networks {
                        call.reject("Choose a screenshot of Settings → Wi-Fi showing the network list, or type the network name.")
                    } else {
                        call.reject("Choose a clear image with one WPA personal Wi-Fi QR code, or enter the details manually.")
                    }
                }
            }
        }
    }
}

private enum WifiCode {
    static func image(_ data: Data) -> CGImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 2048
        ]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) == 1 else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    static func read(_ image: CGImage) -> [String: String]? {
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.qr]
        do { try VNImageRequestHandler(cgImage: image).perform([request]) }
        catch { return nil }
        guard let codes = request.results, codes.count == 1,
              let value = codes[0].payloadStringValue else { return nil }
        return parse(value)
    }

    static func parse(_ value: String) -> [String: String]? {
        guard value.hasPrefix("WIFI:"), value.hasSuffix(";;"),
              value.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        var fields: [String: String] = [:]
        var field = "", escaped = false
        // Consume one terminating semicolon per field and leave the final sentinel.
        for c in value.dropFirst(5).dropLast().unicodeScalars {
            if escaped {
                guard "\\;,:\"".unicodeScalars.contains(c) else { return nil }
                field.unicodeScalars.append(c)
                escaped = false
            } else if c == "\\" {
                guard field.utf8.count >= 2 else { return nil }
                escaped = true
            } else if c == ";" {
                guard field.dropFirst().first == ":" else { return nil }
                let key = String(field.prefix(1))
                guard ["T", "S", "P", "H"].contains(key), fields[key] == nil else { return nil }
                fields[key] = String(field.dropFirst(2))
                field = ""
            } else {
                field.unicodeScalars.append(c)
            }
        }
        guard !escaped, field.isEmpty,
              let type = fields["T"], ["WPA", "WPA2", "WPA3", "SAE"].contains(type),
              ["true", "false"].contains(fields["H"] ?? "false"),
              let ssid = fields["S"], !ssid.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              ssid.utf8.count <= 32, let password = fields["P"], (8...63).contains(password.utf8.count)
        else { return nil }
        return ["ssid": ssid, "password": password]
    }
}

private enum WifiList {
    static func read(_ image: CGImage) -> [String] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        // Dictionary correction can turn an SSID into a different word.
        request.usesLanguageCorrection = false
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        do { try VNImageRequestHandler(cgImage: image).perform([request]) }
        catch { return [] }
        let lines = (request.results ?? []).sorted { $0.boundingBox.midY > $1.boundingBox.midY }
        return names(in: lines.compactMap { line in
            // Network names are left aligned. Ignore status and detail icons on the right.
            guard line.boundingBox.minX < 0.4, let text = line.topCandidates(1).first else { return nil }
            let name = text.string
            // Vision can join the blue checkmark to the current name as a "V".
            // Only remove a glyph spanning the separate icon column and gap.
            if line.boundingBox.minX < 0.11, let first = name.first, first == "V" || first == "v",
               let mark = try? text.boundingBox(for: name.startIndex..<name.index(after: name.startIndex)),
               mark.boundingBox.width > 0.052, mark.boundingBox.maxX >= 0.125 {
                return String(name.dropFirst())
            }
            return name
        })
    }

    // Use folded text only for matching Settings labels. Keep the original
    // spelling, case, punctuation, spaces and byte identity of network names.
    static func names(in lines: [String]) -> [String] {
        let titles: Set<String> = ["wifi", "wifl", "wlan", "无线局域网", "无线网络"]
        let sections: Set<String> = [
            "networks", "mynetworks", "othernetworks", "knownnetworks", "personalhotspots",
            "网络", "我的网络", "其他网络", "其它网络", "已知网络", "个人热点"
        ]
        let footer: Set<String> = [
            "other", "asktojoinnetworks", "autojoinhotspot", "其他", "其它", "询问是否加入网络", "自动加入热点"
        ]
        let labels: Set<String> = [
            "settings", "edit", "back", "privacywarning", "weaksecurity", "nointernetconnection",
            "nointernet", "nointernetaccess", "unsecurednetwork", "lowdatamode", "hiddennetwork",
            "notconnected", "securityrecommendation", "设置", "编辑", "返回", "隐私警告", "安全性低",
            "弱安全性", "无互联网连接", "无法连接互联网", "不安全的网络", "低数据模式", "隐藏网络",
            "未连接", "未连接到互联网", "无互联网访问权限", "安全性建议"
        ]
        let rows = lines.map { line -> (name: String, label: String) in
            var name = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if let first = name.first, "✓✔√".contains(first) { name.removeFirst() }
            for suffix in [" (i)", " ⓘ", " 🔒", " 🔓"] where name.hasSuffix(suffix) {
                name.removeLast(suffix.count)
            }
            name = name.trimmingCharacters(in: .whitespaces)
            // Vision sometimes includes the spinner or warning symbol with a heading.
            let label = name.lowercased().filter { $0.isLetter || $0.isNumber }
            return (name, label)
        }
        // Reject unrelated pictures and network-detail screenshots. A connected
        // network can appear between the Wi-Fi switch and the first section.
        let protected = rows.contains { row in
            ["password", "wifipassword", "密码", "无线局域网密码"].contains(row.label) ||
                row.name.range(of: #"^(?:wi[\s-]?fi\s*)?(?:password|密码|无线局域网密码)\s*[:：]"#,
                               options: [.regularExpression, .caseInsensitive]) != nil
        }
        guard !protected, let section = rows.firstIndex(where: { sections.contains($0.label) })
        else { return [] }
        let start = rows[..<section].lastIndex { titles.contains($0.label) } ?? section
        var seen = Set<Data>()
        var names: [String] = []
        for (name, label) in rows[start...] {
            if footer.contains(label) || label.hasPrefix("asktojoinnetworks") || label.hasPrefix("询问是否加入网络") { break }
            guard !titles.contains(label), !sections.contains(label), !labels.contains(label),
                  (1...32).contains(name.utf8.count), name.rangeOfCharacter(from: .controlCharacters) == nil,
                  name.range(of: #"^(?:\d{1,2}:\d{2}(?:\s?[AP]M)?|[^\p{L}\p{N}]+|\(i\)|ⓘ)$"#, options: [.regularExpression, .caseInsensitive]) == nil,
                  !name.lowercased().hasPrefix("wifi:"), seen.insert(Data(name.utf8)).inserted else { continue }
            names.append(name)
        }
        return names
    }
}
