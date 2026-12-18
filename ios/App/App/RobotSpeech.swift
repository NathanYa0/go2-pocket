import Foundation
import Capacitor
import Speech
import AVFoundation

/// Receives PCM from the robot's WebRTC audio. Never opens the iPhone microphone.
@objc(RobotSpeechPlugin)
public class RobotSpeechPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "RobotSpeechPlugin"
    public let jsName = "RobotSpeech"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "append", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finish", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var session: String?
    private var timeout: DispatchWorkItem?
    private var backgroundObserver: NSObjectProtocol?

    public override func load() {
        backgroundObserver = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self = self, let id = self.session else { return }
            self.notifyListeners("result", data: ["session": id, "error": "Recording cancelled in background."])
            self.clear()
        }
    }
    deinit { if let observer = backgroundObserver { NotificationCenter.default.removeObserver(observer) } }
    private func clear() {
        session = nil; timeout?.cancel(); timeout = nil
        task?.cancel(); task = nil; request = nil; recognizer = nil
    }
    @objc func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let speech = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
            call.resolve(["supported": speech?.supportsOnDeviceRecognition == true])
        }
    }
    @objc func start(_ call: CAPPluginCall) {
        guard let id = call.getString("session") else { call.reject("Missing recording session"); return }
        DispatchQueue.main.async {
            self.clear(); self.session = id
            SFSpeechRecognizer.requestAuthorization { authorization in
                DispatchQueue.main.async {
                    guard self.session == id else { call.reject("Recording cancelled"); return }
                    guard authorization == .authorized else { self.clear(); call.reject("Allow Speech Recognition in iPhone Settings for Go2 Pocket."); return }
                    guard let speech = SFSpeechRecognizer(locale: Locale(identifier: "en-US")), speech.supportsOnDeviceRecognition, speech.isAvailable else {
                        self.clear(); call.reject("On-device English recognition is unavailable on this iPhone."); return
                    }
                    let request = SFSpeechAudioBufferRecognitionRequest()
                    request.requiresOnDeviceRecognition = true
                    request.shouldReportPartialResults = true
                    request.taskHint = .dictation
                    self.recognizer = speech; self.request = request
                    self.task = speech.recognitionTask(with: request) { result, error in
                        DispatchQueue.main.async {
                            guard self.session == id else { return }
                            if let result = result {
                                self.notifyListeners("result", data: ["session": id, "text": result.bestTranscription.formattedString, "final": result.isFinal])
                                if result.isFinal { self.clear(); return }
                            }
                            if let error = error {
                                self.notifyListeners("result", data: ["session": id, "error": error.localizedDescription])
                                self.clear()
                            }
                        }
                    }
                    self.setTimeout(id, seconds: 70)
                    call.resolve()
                }
            }
        }
    }
    private func setTimeout(_ id: String, seconds: Double) {
        timeout?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, self.session == id else { return }
            self.notifyListeners("result", data: ["session": id, "error": "Speech recognition timed out. Try recording again."])
            self.clear()
        }
        timeout = work; DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: work)
    }
    @objc func append(_ call: CAPPluginCall) {
        guard let id = call.getString("session"), let encoded = call.getString("pcm"),
              let data = Data(base64Encoded: encoded), !data.isEmpty, data.count <= 32000, data.count % 2 == 0 else { call.reject("Invalid PCM audio"); return }
        DispatchQueue.main.async {
            guard self.session == id, let request = self.request else { call.reject("Recording is no longer active"); return }
            let count = data.count / 2
            guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false),
                  let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)), let samples = buffer.floatChannelData?[0] else { call.reject("Cannot create audio buffer"); return }
            buffer.frameLength = AVAudioFrameCount(count)
            data.withUnsafeBytes { (bytes: UnsafeRawBufferPointer) in
                for i in 0..<count {
                    let word = UInt16(bytes[i * 2]) | UInt16(bytes[i * 2 + 1]) << 8
                    samples[i] = Float(Int16(bitPattern: word)) / 32768.0
                }
            }
            request.append(buffer); call.resolve()
        }
    }
    @objc func finish(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let id = call.getString("session"), self.session == id else { call.resolve(); return }
            self.request?.endAudio(); self.setTimeout(id, seconds: 10); call.resolve()
        }
    }
    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.session == call.getString("session") { self.clear() }
            call.resolve()
        }
    }
}
