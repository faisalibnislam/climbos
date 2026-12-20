import Foundation

/// One request and one reply per connection, over a socket file that only climbOS and its helper can open.
enum LocalSocket {
    /// In a folder that only this person can open.
    static let path: String = {
        let folder = URL.homeDirectory.appending(path: "Library/Application Support/climbOS", directoryHint: .isDirectory)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return folder.appending(path: "mcp.sock").path(percentEncoded: false)
    }()
    struct Failure: LocalizedError { let code: Int32; var errorDescription: String? { String(cString: strerror(code)) } }

    private static func open(_ path: String, _ use: (Int32, UnsafePointer<sockaddr>, socklen_t) -> Int32) throws -> Int32 {
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let bytes = Array(path.utf8) + [0]
        guard bytes.count <= MemoryLayout.size(ofValue: address.sun_path) else { throw Failure(code: ENAMETOOLONG) }
        withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw Failure(code: errno) }
        var on: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
        let ok = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { use(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        guard ok == 0 else { let e = errno; close(fd); throw Failure(code: e) }
        return fd
    }
    private static func write(_ data: Data, to fd: Int32) {
        data.withUnsafeBytes { raw in
            var sent = 0
            while sent < raw.count {
                let n = Darwin.write(fd, raw.baseAddress! + sent, raw.count - sent)
                if n < 0, errno == EINTR { continue }
                guard n > 0 else { return }
                sent += n
            }
        }
    }
    /// Reads up to a line break, or to the end.
    private static func read(_ fd: Int32) -> Data {
        var data = Data(), chunk = [UInt8](repeating: 0, count: 65_536)
        while data.count < 32_000_000 {
            let n = Darwin.read(fd, &chunk, chunk.count)
            if n < 0, errno == EINTR { continue }
            guard n > 0 else { break }
            data.append(contentsOf: chunk[0..<n])
            if chunk[n - 1] == 10 { break }
        }
        return data
    }

    /// Listens until the app quits. Does nothing when another copy of climbOS is already listening.
    static func listen(_ path: String, handler: @escaping @Sendable (Data) async -> Data) throws {
        if let other = try? open(path, { connect($0, $1, $2) }) { close(other); return }
        unlink(path)
        let server = try open(path) { bind($0, $1, $2) }
        guard Darwin.listen(server, 8) == 0 else { let e = errno; close(server); throw Failure(code: e) }
        Thread.detachNewThread {
            while true {
                let fd = accept(server, nil, nil)
                if fd < 0 { if errno == EINTR || errno == ECONNABORTED { continue }; break }
                var on: Int32 = 1, limit = timeval(tv_sec: 10, tv_usec: 0)
                setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
                setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &limit, socklen_t(MemoryLayout<timeval>.size))
                DispatchQueue.global().async {
                    let request = read(fd)
                    guard !request.isEmpty else { close(fd); return }
                    Task {
                        let reply = await handler(request)
                        DispatchQueue.global().async { write(reply + [10], to: fd); close(fd) }
                    }
                }
            }
        }
    }

    static func ask(_ path: String, _ request: Data) async throws -> Data {
        try await withCheckedThrowingContinuation { c in
            DispatchQueue.global().async {
                do {
                    let fd = try open(path) { connect($0, $1, $2) }
                    write(request + [10], to: fd)
                    let reply = read(fd)
                    close(fd)
                    if reply.isEmpty { throw Failure(code: ECONNRESET) }
                    c.resume(returning: reply)
                } catch { c.resume(throwing: error) }
            }
        }
    }
}
