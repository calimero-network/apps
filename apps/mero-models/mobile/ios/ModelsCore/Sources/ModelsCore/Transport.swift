import Foundation
import MeroKit

extension MeroInstanceBackend {
    /// The generated client over this backend's contract, bound to one scene.
    public func modelsClient(_ contextId: String) -> ModelsClient {
        ModelsClient(backend: self, app: contextId)
    }
}

/// Mesh and texture bytes, stored as files of the scene's app instance. The
/// app reads them through the contract's `readBlob` stream view.
public protocol BlobLoading: Sendable {
    func blob(id: String, contextId: String) async throws -> Data
}

/// No blobs: meshes stay as placeholder boxes.
public struct NoBlobs: BlobLoading {
    public init() {}
    public func blob(id: String, contextId: String) async throws -> Data {
        throw URLError(.resourceUnavailable)
    }
}
