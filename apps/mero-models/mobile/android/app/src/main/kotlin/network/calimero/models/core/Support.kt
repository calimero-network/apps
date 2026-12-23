package network.calimero.models.core

import com.calimero.mero.app.MeroInstanceBackend
import network.calimero.models.generated.client.ModelsClient
import java.io.IOException

/** The generated client over this backend's contract, bound to one scene. */
fun MeroInstanceBackend.modelsClient(contextId: String): ModelsClient = ModelsClient(this, contextId)

/**
 * Mesh and texture bytes, stored as files of the scene's app instance. The app reads them through
 * the contract's `readBlob` stream view. (Swift `BlobLoading`.)
 */
fun interface BlobLoading {
    suspend fun blob(
        id: String,
        contextId: String,
    ): ByteArray
}

/** No blobs: meshes stay as placeholder boxes. */
val NoBlobs = BlobLoading { _, _ -> throw IOException("no blob store") }
