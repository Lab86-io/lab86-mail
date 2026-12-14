@preconcurrency import AVFoundation
import CoreLocation
import MapKit
import Observation
@preconcurrency import Speech
import SwiftUI

@MainActor protocol SpeechInput: AnyObject {
    func speechPermission() async -> Bool
    func microphonePermission() async -> Bool
    func begin(_ update: @escaping @MainActor @Sendable (String?, Bool, String?) -> Void) throws
    func finish()
    func cancel()
}

@MainActor
@Observable
final class CaptureVoiceCoordinator {
    private let input: any SpeechInput
    private var generation = 0
    private var phase: ScenePhase = .inactive
    private var activation: CheckedContinuation<Void, Never>?
    private var finishTimeout: Task<Void, Never>?

    private(set) var isStarting = false
    private(set) var isRecording = false
    private(set) var isFinishing = false
    private(set) var transcript = ""
    private(set) var finalText: String?
    private(set) var lastSpeech: ContinuousClock.Instant?
    private(set) var cadence = 0.35
    var errorMessage: String?
    var isCapturing: Bool { isStarting || isRecording || isFinishing }
    var status: String { isStarting ? "Starting microphone…" : isFinishing ? "Finishing…" : "Listening…" }

    init(input: any SpeechInput = AppleSpeechInput()) {
        self.input = input
    }

    static let unusableInputText = "The microphone gave no usable audio format. You can keep typing."

    nonisolated static func inputFormatIsUsable(sampleRate: Double, channelCount: UInt32) -> Bool {
        sampleRate > 0 && channelCount > 0
    }

    // A permission prompt can temporarily make the scene inactive. Wait for
    // this scene to return before opening the mic, even if permission is granted.
    func sceneChanged(_ next: ScenePhase) {
        phase = next
        if next == .active {
            activation?.resume()
            activation = nil
        } else if next == .background || !isStarting {
            stop()
        }
    }

    func toggle() async {
        if isCapturing { finish(); return }
        guard phase == .active, !Task.isCancelled else { return }
        generation += 1
        let turn = generation
        isStarting = true
        transcript = ""
        finalText = nil
        lastSpeech = nil
        cadence = 0.35
        errorMessage = nil
        defer { if generation == turn { isStarting = false } }

        let speech = await input.speechPermission()
        guard generation == turn, !Task.isCancelled else { return }
        guard speech else {
            errorMessage = "Speech recognition permission was not granted. You can keep typing."
            return
        }
        let microphone = await input.microphonePermission()
        guard generation == turn, !Task.isCancelled else { return }
        guard microphone else {
            errorMessage = "Microphone permission was not granted. You can keep typing."
            return
        }
        if phase == .inactive {
            await withCheckedContinuation { activation = $0 }
        }
        guard generation == turn, phase == .active, !Task.isCancelled else { return }
        do {
            try input.begin { [weak self] words, final, failure in
                guard let self, self.generation == turn else { return }
                if let words, !words.isEmpty, words != self.transcript {
                    let now = ContinuousClock.now
                    if let prior = self.lastSpeech {
                        let delta = prior.duration(to: now).components
                        let gap = Double(delta.seconds) + Double(delta.attoseconds) / 1e18
                        self.cadence = 0.6 * self.cadence + 0.4 * min(1.5, max(0.12, gap))
                    }
                    self.lastSpeech = now
                    self.transcript = words
                }
                if final { self.finalText = self.transcript }
                if let failure, !final { self.errorMessage = failure }
                if final || failure != nil { self.stop() }
            }
            isRecording = true
        } catch {
            errorMessage = error.localizedDescription
            stop()
        }
    }

    // A deliberate Stop accepts the recognizer's last words for this capture.
    // Bound the wait in case the speech service goes away without a callback.
    func finish() {
        guard !isFinishing else { return }
        guard isRecording else { stop(); return }
        let turn = generation
        isRecording = false
        isFinishing = true
        finishTimeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(3)) } catch { return }
            guard let self, self.generation == turn, self.isFinishing else { return }
            self.errorMessage = "Speech recognition timed out. Check the last words before sending."
            self.stop()
        }
        input.finish()
    }

    // Dismissal, replacement and scene changes discard all late callbacks.
    func stop() {
        generation += 1
        activation?.resume()
        activation = nil
        finishTimeout?.cancel()
        finishTimeout = nil
        isStarting = false
        isRecording = false
        isFinishing = false
        input.cancel()
    }
}

@MainActor private final class AppleSpeechInput: SpeechInput {
    private let recognizer = SFSpeechRecognizer()
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?

    private var hasTap = false
    #if os(iOS)
    private var previousAudio: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
    #endif
    func finish() {
        stopMicrophone()
        task?.finish()
    }

    func cancel() {
        stopMicrophone()
        task?.cancel()
        task = nil
    }

    private func stopMicrophone() {
        if engine.isRunning { engine.stop() }
        if hasTap {
            engine.inputNode.removeTap(onBus: 0)
            hasTap = false
        }
        request?.endAudio()
        request = nil
        #if os(iOS)
        if let previousAudio {
            self.previousAudio = nil
            let session = AVAudioSession.sharedInstance()
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            try? session.setCategory(previousAudio.0, mode: previousAudio.1, options: previousAudio.2)
        }
        #endif
    }

    // The system calls these two closures off the main thread. A closure
    // written inside this main-actor class inherits its isolation and traps
    // there, so both live in nonisolated statics.
    nonisolated private static func requestSpeechAuthorization() async -> SFSpeechRecognizerAuthorizationStatus {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
        }
    }

    nonisolated private static func installTap(
        on input: AVAudioInputNode,
        format: AVAudioFormat,
        request: SFSpeechAudioBufferRecognitionRequest
    ) {
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            request.append(buffer)
        }
    }

    func speechPermission() async -> Bool {
        await Self.requestSpeechAuthorization() == .authorized
    }

    func microphonePermission() async -> Bool {
        #if os(iOS)
        await AVAudioApplication.requestRecordPermission()
        #else
        await AVCaptureDevice.requestAccess(for: .audio)
        #endif
    }

    func begin(_ update: @escaping @MainActor @Sendable (String?, Bool, String?) -> Void) throws {
        guard let recognizer, recognizer.isAvailable else {
            throw RecordingError(message: "Speech recognition is unavailable. You can keep typing.")
        }
        #if os(iOS)
        // AVAudioSession is an iOS concept; the Mac's audio engine taps the
        // default input without a session category.
        let session = AVAudioSession.sharedInstance()
        previousAudio = (session.category, session.mode, session.categoryOptions)
        try session.setCategory(.record, mode: .measurement)
        try session.setActive(true)
        #endif

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        self.request = request
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard CaptureVoiceCoordinator.inputFormatIsUsable(sampleRate: format.sampleRate, channelCount: format.channelCount) else {
            throw RecordingError(message: CaptureVoiceCoordinator.unusableInputText)
        }
        Self.installTap(on: input, format: format, request: request)
        hasTap = true
        engine.prepare()
        try engine.start()
        task = recognizer.recognitionTask(with: request) { result, error in
            let words = result?.bestTranscription.formattedString
            let final = result?.isFinal == true
            let failure = error?.localizedDescription
            Task { @MainActor in update(words, final, failure) }
        }
    }

    private struct RecordingError: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }
}

struct LocationLookupGeneration: Equatable {
    private(set) var value = 0

    @discardableResult
    mutating func invalidate() -> Int {
        value &+= 1
        return value
    }

    func isCurrent(_ candidate: Int) -> Bool {
        candidate == value
    }
}

@MainActor
protocol CaptureLocationManaging: AnyObject {
    var delegate: (any CLLocationManagerDelegate)? { get set }
    var desiredAccuracy: CLLocationAccuracy { get set }
    var authorizationStatus: CLAuthorizationStatus { get }

    func requestWhenInUseAuthorization()
    func requestLocation()
}

extension CLLocationManager: CaptureLocationManaging {}

@MainActor
protocol CaptureLocationLabelResolving: AnyObject {
    func resolveLabel(for location: CLLocation) async -> String?
    func cancel()
}

// MapKit's reverse geocoding replaced CLGeocoder in the 26 SDKs; the label
// is the city with its region ("Rochester, NY"), the same shape the old
// locality + administrative-area pair produced.
@MainActor
final class SystemLocationLabelResolver: CaptureLocationLabelResolving {
    private var request: MKReverseGeocodingRequest?

    func resolveLabel(for location: CLLocation) async -> String? {
        request?.cancel()
        guard let request = MKReverseGeocodingRequest(location: location) else { return nil }
        self.request = request
        defer { if self.request === request { self.request = nil } }
        guard let item = try? await request.mapItems.first else { return nil }
        return Self.label(for: item)
    }

    nonisolated static func label(for item: MKMapItem) -> String? {
        let representations = item.addressRepresentations
        let candidates = [representations?.cityWithContext, representations?.regionName, item.name]
        let label = candidates
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
        return label
    }

    func cancel() {
        request?.cancel()
        request = nil
    }
}

@MainActor
@Observable
final class CaptureLocationCoordinator: NSObject, CLLocationManagerDelegate {
    private let manager: any CaptureLocationManaging
    private let labelResolver: any CaptureLocationLabelResolving
    private(set) var location: CLLocation?
    private(set) var locationLabel: String?
    private(set) var isRequesting = false
    var errorMessage: String?
    private var lookupGeneration = LocationLookupGeneration()

    init(
        manager: any CaptureLocationManaging = CLLocationManager(),
        labelResolver: any CaptureLocationLabelResolving = SystemLocationLabelResolver()
    ) {
        self.manager = manager
        self.labelResolver = labelResolver
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    nonisolated static func isValidHorizontalAccuracy(_ accuracy: CLLocationAccuracy) -> Bool {
        accuracy >= 0
    }

    // One platform-specific notion of "may request a fix", shared by the
    // explicit request and the authorization callback so neither path can
    // drift (macOS reports `.authorized`, iOS `.authorizedWhenInUse`).
    nonisolated static func grantsLocation(_ status: CLAuthorizationStatus) -> Bool {
        #if os(macOS)
        return status == .authorizedAlways || status == .authorized
        #else
        return status == .authorizedAlways || status == .authorizedWhenInUse
        #endif
    }

    func requestOnce() {
        errorMessage = nil
        let status = manager.authorizationStatus
        if Self.grantsLocation(status) {
            isRequesting = true
            manager.requestLocation()
            return
        }
        switch status {
        case .notDetermined:
            isRequesting = true
            manager.requestWhenInUseAuthorization()
        case .denied, .restricted:
            errorMessage = "Location permission is off. No location will be attached."
        default:
            errorMessage = "Location is unavailable. No location will be attached."
        }
    }

    func clear() {
        lookupGeneration.invalidate()
        labelResolver.cancel()
        location = nil
        locationLabel = nil
        isRequesting = false
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = manager.authorizationStatus
        Task { @MainActor [weak self] in
            guard let self else { return }
            if Self.grantsLocation(status) {
                self.manager.requestLocation()
            } else if status == .denied || status == .restricted {
                self.isRequesting = false
                self.errorMessage = "Location permission is off. No location will be attached."
            }
        }
    }

    nonisolated func locationManager(
        _ manager: CLLocationManager,
        didUpdateLocations locations: [CLLocation]
    ) {
        Task { @MainActor in
            guard let latest = locations.last else {
                isRequesting = false
                return
            }
            let generation = lookupGeneration.invalidate()
            labelResolver.cancel()
            guard Self.isValidHorizontalAccuracy(latest.horizontalAccuracy) else {
                isRequesting = false
                errorMessage = "Location accuracy is unavailable. Try again."
                return
            }
            location = latest
            locationLabel = nil
            isRequesting = false
            if let resolvedLabel = await labelResolver.resolveLabel(for: latest) {
                guard lookupGeneration.isCurrent(generation),
                      location?.timestamp == latest.timestamp else { return }
                locationLabel = resolvedLabel
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let message = error.localizedDescription
        Task { @MainActor in
            isRequesting = false
            errorMessage = message
        }
    }
}
