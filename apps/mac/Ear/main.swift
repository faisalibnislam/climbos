import Foundation

// Listens to one film or recording and quits, with Apple's own recognizer and, from macOS 27, its framework for music. Nothing leaves this Mac.
// It is a program of its own because those keep up to 700 MB for as long as the process lives, and because a process can always be stopped.
// The app writes one line of JSON to it and reads lines back: how far it is, at least once a second, and then what was heard.

let out = FileHandle.standardOutput
@Sendable func say(_ s: Ear.Say) { if let line = try? JSONEncoder().encode(s) { try? out.write(contentsOf: line + [10]) } }

guard let line = readLine(), let ask = try? JSONDecoder().decode(Ear.Ask.self, from: Data(line.utf8)) else { exit(64) }
// The app has closed the line: it quit, or nobody waits for this any more.
Thread.detachNewThread { while readLine() != nil {}; exit(1) }

let listener = Listener(ask)
Task.detached { while true { let (p, what) = listener.progress.now; say(.init(p: p, what: what)); try? await Task.sleep(for: .milliseconds(500)) } }
Task.detached { say(.init(done: await listener.listen())); exit(0) }
dispatchMain()
