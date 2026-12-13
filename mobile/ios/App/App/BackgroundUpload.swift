import Foundation
import Capacitor

/// Sends photos and videos with an iOS background URLSession, so an upload
/// keeps going when the app is closed or the phone is locked, and picks up
/// again by itself when the connection comes back.
///
/// The web view can't hand a picked file to native code by path, so the app
/// copies it over in pieces (begin, append, then start). The request body is
/// the same multipart form the web view would send to /api/uploads. Where the
/// file goes afterwards (a post or an album) is in the address, so the site
/// files it even if the app is never opened again.
@objc(BackgroundUploadPlugin)
public class BackgroundUploadPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "BackgroundUploadPlugin"
    public let jsName = "BackgroundUpload"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "begin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "append", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise),
    ]

    private struct Pending {
        let file: URL
        let boundary: String
        let handle: FileHandle
    }
    private var pending: [String: Pending] = [:]
    private let lock = NSLock()

    @objc func begin(_ call: CAPPluginCall) {
        let name = (call.getString("name") ?? "file").replacingOccurrences(of: "\"", with: "")
            .replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\n", with: "")
        let type = call.getString("type") ?? "application/octet-stream"
        let id = UUID().uuidString
        let boundary = "nl-\(UUID().uuidString)"
        do {
            let file = try BackgroundUploads.shared.folder().appendingPathComponent("\(id).body")
            let head = "--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: \(type)\r\n\r\n"
            guard FileManager.default.createFile(atPath: file.path, contents: Data(head.utf8)) else {
                return call.reject("Couldn't make room for the upload")
            }
            let handle = try FileHandle(forWritingTo: file)
            handle.seekToEndOfFile()
            lock.lock()
            pending[id] = Pending(file: file, boundary: boundary, handle: handle)
            lock.unlock()
            call.resolve(["id": id])
        } catch {
            call.reject("Couldn't make room for the upload", nil, error)
        }
    }

    @objc func append(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let base64 = call.getString("data"),
              let data = Data(base64Encoded: base64) else { return call.reject("id and data are required") }
        lock.lock()
        let p = pending[id]
        lock.unlock()
        guard let p else { return call.reject("No such upload") }
        p.handle.write(data)
        call.resolve()
    }

    @objc func start(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let address = call.getString("url"), let url = URL(string: address),
              url.scheme == "https" || url.host == "localhost" else { return call.reject("id and an https url are required") }
        lock.lock()
        let p = pending.removeValue(forKey: id)
        lock.unlock()
        guard let p else { return call.reject("No such upload") }
        p.handle.write(Data("\r\n--\(p.boundary)--\r\n".utf8))
        p.handle.closeFile()
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("multipart/form-data; boundary=\(p.boundary)", forHTTPHeaderField: "Content-Type")
        if let token = call.getString("token") { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        BackgroundUploads.shared.send(request, file: p.file, attempt: 1)
        call.resolve()
    }

    @objc func cancel(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { return call.reject("id is required") }
        lock.lock()
        let p = pending.removeValue(forKey: id)
        lock.unlock()
        if let p {
            p.handle.closeFile()
            try? FileManager.default.removeItem(at: p.file)
        }
        call.resolve()
    }
}

/// The background session itself. It outlives the web view: iOS wakes the
/// app (AppDelegate) to say how an upload ended, even after it was closed.
final class BackgroundUploads: NSObject, URLSessionDataDelegate {
    static let shared = BackgroundUploads()
    static let identifier = "com.yeix.northernlights.uploads"
    private static let maxAttempts = 5

    /// Given by iOS when it wakes the app for finished uploads; called once they're handled.
    var finishedEvents: (() -> Void)?

    lazy var session: URLSession = {
        let config = URLSessionConfiguration.background(withIdentifier: Self.identifier)
        config.sessionSendsLaunchEvents = true
        config.isDiscretionary = false
        config.httpMaximumConnectionsPerHost = 1 // one file after another, in the order picked
        return URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }()

    func folder() throws -> URL {
        let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let dir = base.appendingPathComponent("uploads", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    /// Starts the session (so iOS can report on uploads from before) and clears files left from long ago.
    func wake() {
        _ = session
        guard let dir = try? folder(),
              let files = try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey]) else { return }
        let weekAgo = Date().addingTimeInterval(-7 * 24 * 3600)
        for f in files {
            let changed = (try? f.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? Date()
            if changed < weekAgo { try? FileManager.default.removeItem(at: f) }
        }
    }

    func send(_ request: URLRequest, file: URL, attempt: Int) {
        let task = session.uploadTask(with: request, fromFile: file)
        task.taskDescription = "\(attempt)|\(file.path)"
        if attempt > 1 { task.earliestBeginDate = Date().addingTimeInterval(Double(attempt * attempt) * 15) }
        task.resume()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let parts = (task.taskDescription ?? "").split(separator: "|", maxSplits: 1).map(String.init)
        guard parts.count == 2, let attempt = Int(parts[0]) else { return }
        let file = URL(fileURLWithPath: parts[1])
        let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
        // Done, or refused for good (signed out, too large, post deleted): the file can go.
        let finished = error == nil && status < 500 && status != 408 && status != 429
        if !finished, attempt < Self.maxAttempts, let request = task.originalRequest,
           FileManager.default.fileExists(atPath: file.path) {
            send(request, file: file, attempt: attempt + 1)
            return
        }
        try? FileManager.default.removeItem(at: file)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        DispatchQueue.main.async {
            self.finishedEvents?()
            self.finishedEvents = nil
        }
    }
}
