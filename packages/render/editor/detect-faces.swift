// Local, upright normalized face rectangles. No identity recognition or image output.
import Foundation
import AVFoundation
import Vision

guard CommandLine.arguments.count == 3, let fps = Int32(CommandLine.arguments[2]), fps > 0 else {
    fatalError("Expected recording path and sample rate")
}
let asset = AVURLAsset(url: URL(fileURLWithPath: CommandLine.arguments[1]))
let generator = AVAssetImageGenerator(asset: asset)
generator.appliesPreferredTrackTransform = true
generator.maximumSize = CGSize(width: 960, height: 960)
generator.requestedTimeToleranceBefore = CMTime(value: 1, timescale: fps * 2)
generator.requestedTimeToleranceAfter = CMTime(value: 1, timescale: fps * 2)
let duration = try await asset.load(.duration).seconds
guard duration.isFinite, duration > 0, duration * Double(fps) <= 100000 else {
    fatalError("Invalid or excessive sample count")
}
struct Face: Encodable {
    let x, y, width, height: Double
}
struct Sample: Encodable {
    let time: Double
    let faces: [Face]
}
var samples: [Sample] = []
for i in 0..<Int(ceil(duration * Double(fps))) {
    let at = CMTime(value: Int64(i), timescale: fps)
    let image = try await generator.image(at: at).image
    let faces = try autoreleasepool { () throws -> [Face] in
        let request = VNDetectFaceRectanglesRequest()
        try VNImageRequestHandler(cgImage: image).perform([request])
        return (request.results ?? []).filter { $0.confidence >= 0.6 }.map {
            let b = $0.boundingBox.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
            return Face(x: b.minX, y: 1 - b.maxY, width: b.width, height: b.height)
        }
    }
    samples.append(Sample(time: at.seconds, faces: faces))
}
FileHandle.standardOutput.write(try JSONEncoder().encode(samples))
