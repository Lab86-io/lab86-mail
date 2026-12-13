@preconcurrency import AVFoundation
import CoreLocation
import MapKit
import Observation
@preconcurrency import Speech

@MainActor
@Observable
final class CaptureVoiceCoordinator: NSObject {
    private let recognizer = SFSpeechRecognizer()
    private let engine = AVAudioEngine()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?

    /// True between the Record tap and the engine's start, so a second tap in
    /// that window does not start the engine twice.
    private(set) var isStarting = false
    private var generation = 0
    private var hasTap = false
    #if os(iOS)
    private var previousAudio: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
    #endif
    var isCapturing: Bool { isStarting || isRecording }

    private(set) var isRecording = false
    private(set) var transcript = ""
    var errorMessage: String?

    static let unusableInputText = "The microphone gave no usable audio format. You can keep typing."

    func toggle() async {
        if isCapturing {
            stop()
        } else {
            await start()
        }
    }

    /// Safe in every state: the tap, the request, and the task go whether or
    /// not the engine ran, so a start that failed leaves nothing for the
    /// next Record to trip on.
    func stop() {
        generation += 1
        isStarting = false
        if engine.isRunning { engine.stop() }
        if hasTap {
            engine.inputNode.removeTap(onBus: 0)
            hasTap = false
        }
        request?.endAudio()
        request = nil
        task?.cancel()
        task = nil
        isRecording = false
        #if os(iOS)
        if let previousAudio {
            self.previousAudio = nil
            let session = AVAudioSession.sharedInstance()
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            try? session.setCategory(previousAudio.0, mode: previousAudio.1, options: previousAudio.2)
        }
        #endif
    }

    /// A format the tap can take: a 0 Hz or 0-channel format raises inside
    /// `installTap`.
    nonisolated static func inputFormatIsUsable(sampleRate: Double, channelCount: UInt32) -> Bool {
        sampleRate > 0 && channelCount > 0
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

    private func start() async {
        guard !Task.isCancelled else { return }
        generation += 1
        let turn = generation
        isStarting = true
        transcript = ""
        defer { if generation == turn { isStarting = false } }
        errorMessage = nil
        let speech = await Self.requestSpeechAuthorization()
        guard generation == turn, !Task.isCancelled else { return }
        guard speech == .authorized else {
            errorMessage = "Speech recognition permission was not granted. You can keep typing."
            return
        }
        #if os(iOS)
        let microphone = await AVAudioApplication.requestRecordPermission()
        #else
        let microphone = await AVCaptureDevice.requestAccess(for: .audio)
        #endif
        guard generation == turn, !Task.isCancelled else { return }
        guard let recognizer, recognizer.isAvailable else {
            errorMessage = "Speech recognition is unavailable. You can keep typing."
            return
        }
        guard microphone else {
            errorMessage = "Microphone permission was not granted. You can keep typing."
            return
        }
        do {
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
            guard Self.inputFormatIsUsable(sampleRate: format.sampleRate, channelCount: format.channelCount) else {
                errorMessage = Self.unusableInputText
                stop()
                return
            }
            Self.installTap(on: input, format: format, request: request)
            hasTap = true
            engine.prepare()
            try engine.start()
            isRecording = true
            task = recognizer.recognitionTask(with: request) { [weak self] result, error in
                let words = result?.bestTranscription.formattedString
                let final = result?.isFinal == true
                let failure = error?.localizedDescription
                Task { @MainActor in
                    guard let self, self.generation == turn else { return }
                    if let words { self.transcript = words }
                    if let failure, !final { self.errorMessage = failure }
                    if final || failure != nil { self.stop() }
                }
            }
        } catch {
            errorMessage = error.localizedDescription
            stop()
        }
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
