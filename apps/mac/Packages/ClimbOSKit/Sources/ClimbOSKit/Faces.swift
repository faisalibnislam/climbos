import Foundation

/// How someone in a visitor's picture looks. It only helps to pick the picture.
public enum Look: String, Codable, CaseIterable, Sendable {
    case white, black, eastAsian = "east_asian", southeastAsian = "southeast_asian", southAsian = "south_asian", middleEastern = "middle_eastern", latino, mixed
}

/// Visitors' pictures: AI-made portraits on avatars.climbos.app. packages/engine chooses them, the same code the website runs.
public enum Faces {
    public static func isValid(_ face: String) -> Bool { face.utf8.count == 5 && face.utf8.allSatisfy { (48...57).contains($0) } }

    /// Gives a picture to everyone who has none. Nobody in the set gets the same one.
    public static func give(_ people: [Persona], looks: [Look] = []) throws -> [Persona] {
        guard people.contains(where: { $0.face == nil }) else { return people }
        let json = try ReportHTML.call("faces", [ReportHTML.json(people), ReportHTML.json(looks)])
        return try JSONDecoder().decode([Persona].self, from: Data(json.utf8))
    }
    /// Another picture. `like` keeps the appearance of the one they have, and a higher `skip` gives other choices.
    public static func choose(for person: Persona, besides others: [Persona], like: String?, skip: Int) -> String? {
        try? ReportHTML.call("face", [ReportHTML.json(person), ReportHTML.json(others.compactMap(\.face)), like ?? "", skip])
    }

    private static let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.urlCache = URLCache(memoryCapacity: 8 << 20, diskCapacity: 100 << 20)
        c.requestCachePolicy = .returnCacheDataElseLoad
        c.timeoutIntervalForRequest = 10
        return URLSession(configuration: c)
    }()
    /// The picture's file, 128 pixels for lists and reports or 512. Nothing when this Mac is offline and hasn't shown it before.
    public static func file(_ face: String, large: Bool = false) async -> Data? {
        guard isValid(face), let url = URL(string: "https://avatars.climbos.app/\(large ? 512 : 128)/\(face).webp"),
              let (data, r) = try? await session.data(from: url), (r as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return data
    }
    /// The pictures of everyone in a run, for a report that must stand alone.
    public static func files(for run: Run) async -> [String: Data] {
        await withTaskGroup(of: (String, Data?).self) { group in
            for face in Set(run.visits.compactMap(\.persona.face)) { group.addTask { (face, await file(face)) } }
            return await group.reduce(into: [:]) { $0[$1.0] = $1.1 }
        }
    }
}
