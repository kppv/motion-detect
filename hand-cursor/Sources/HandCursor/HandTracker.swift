import AVFoundation
import Vision

typealias Joint = VNHumanHandPoseObservation.JointName

/// One camera frame with a detected hand.
struct HandFrame {
    /// Joints in normalized image coordinates, mirrored like a mirror, origin at the top left.
    var joints: [Joint: CGPoint]
    /// Frame width / height, to measure distances in square pixels.
    var aspect: Double
    /// Presentation time, seconds.
    var time: Double
}

enum HandTrackerError: LocalizedError {
    case noCamera
    case cannotAddInput
    case cannotAddOutput

    var errorDescription: String? {
        switch self {
        case .noCamera: "No camera found"
        case .cannotAddInput: "Cannot use the camera"
        case .cannotAddOutput: "Cannot read frames from the camera"
        }
    }
}

/// Camera capture + Apple Vision hand pose detection (21 joints, runs on the Neural Engine).
final class HandTracker: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    /// Joints below this confidence are ignored.
    private static let minConfidence: Float = 0.3

    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "hand-cursor.camera", qos: .userInteractive)
    private let request: VNDetectHumanHandPoseRequest = {
        let r = VNDetectHumanHandPoseRequest()
        r.maximumHandCount = 1
        return r
    }()

    /// Called on the camera queue for every frame: a hand, or nil when there is none.
    var onFrame: ((HandFrame?) -> Void)?

    func start() throws {
        // Prefer the built-in camera over iPhone Continuity Camera.
        let device =
            AVCaptureDevice.DiscoverySession(
                deviceTypes: [.builtInWideAngleCamera], mediaType: .video, position: .unspecified
            ).devices.first ?? AVCaptureDevice.default(for: .video)
        guard let device else { throw HandTrackerError.noCamera }

        let input = try AVCaptureDeviceInput(device: device)
        session.beginConfiguration()
        if session.canSetSessionPreset(.hd1280x720) { session.sessionPreset = .hd1280x720 }
        guard session.canAddInput(input) else { throw HandTrackerError.cannotAddInput }
        session.addInput(input)

        let output = AVCaptureVideoDataOutput()
        output.alwaysDiscardsLateVideoFrames = true
        output.setSampleBufferDelegate(self, queue: queue)
        guard session.canAddOutput(output) else { throw HandTrackerError.cannotAddOutput }
        session.addOutput(output)
        // Frames are mirrored in code, so make sure the camera delivers them unmirrored.
        if let conn = output.connection(with: .video), conn.isVideoMirroringSupported {
            conn.automaticallyAdjustsVideoMirroring = false
            conn.isVideoMirrored = false
        }
        session.commitConfiguration()
        queue.async { self.session.startRunning() }
    }

    func stop() {
        queue.async { self.session.stopRunning() }
    }

    func captureOutput(
        _ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection
    ) {
        let time = CMSampleBufferGetPresentationTimeStamp(sampleBuffer).seconds
        var aspect = 16.0 / 9.0
        if let buf = CMSampleBufferGetImageBuffer(sampleBuffer) {
            aspect = Double(CVPixelBufferGetWidth(buf)) / Double(max(1, CVPixelBufferGetHeight(buf)))
        }
        let handler = VNImageRequestHandler(cmSampleBuffer: sampleBuffer, orientation: .up, options: [:])
        guard (try? handler.perform([request])) != nil,
            let hand = request.results?.first,
            let points = try? hand.recognizedPoints(.all)
        else {
            onFrame?(nil)
            return
        }
        var joints: [Joint: CGPoint] = [:]
        for (name, p) in points where p.confidence >= Self.minConfidence {
            // Vision: origin at the bottom left. Mirror x so the hand moves the pointer like a mirror.
            joints[name] = CGPoint(x: 1 - p.location.x, y: 1 - p.location.y)
        }
        onFrame?(HandFrame(joints: joints, aspect: aspect, time: time))
    }
}
