package app.javierconnect.calls

import com.google.firebase.Timestamp
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.firestore.MetadataChanges
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** One coordinator per call. Callbacks run on its serial worker. */
class VoiceMembership(
    private val db: FirebaseFirestore,
    private val signaling: CallSignaling,
    private val uid: String,
    private val session: CallSignaling.Session,
    private val updatePeers: (Set<CallSignaling.Participant>) -> Unit,
    private val onEnded: (Exception?) -> Unit,
    private val worker: ScheduledThreadPoolExecutor = ScheduledThreadPoolExecutor(1)
) {
    private var registration: ListenerRegistration? = null
    private var started = false
    private var ended = false

    @Synchronized
    private fun enqueue(action: () -> Unit) {
        if (!worker.isShutdown) worker.execute { action() }
    }

    fun start(join: Boolean) = enqueue {
        if (!started && !ended) {
            started = true
            try {
                if (join) signaling.join(session) else signaling.start(session)
                observeRoom()
                worker.scheduleWithFixedDelay({ renew() }, 30, 30, TimeUnit.SECONDS)
            } catch (error: Exception) {
                finish(error)
            }
        }
    }

    fun stop() = enqueue { finish(null) }

    private fun observeRoom() {
        registration = db.document("groupCallSignals/family")
            .addSnapshotListener(worker, MetadataChanges.INCLUDE) { snapshot, error ->
                if (!ended) {
                    if (error != null) {
                        finish(error)
                    } else if (snapshot != null && !snapshot.metadata.isFromCache) {
                        val now = System.currentTimeMillis()
                        val members = (snapshot.get("members") as? Map<*, *>)?.mapNotNull { (key, value) ->
                            val member = value as? Map<*, *> ?: return@mapNotNull null
                            val expiry = member["validUntil"] as? Timestamp ?: return@mapNotNull null
                            val participantUid = key as? String ?: return@mapNotNull null
                            val sessionId = member["sessionId"] as? String ?: return@mapNotNull null
                            if (expiry.toDate().time <= now) null
                            else CallSignaling.Participant(participantUid, sessionId)
                        }.orEmpty()
                        val local = CallSignaling.Participant(uid, session.sessionId)
                        if (snapshot.getString("callId") != session.callId || local !in members) finish(null)
                        else updatePeers(members.filter { it.uid != uid }.toSet())
                    }
                }
            }
    }

    private fun renew() {
        if (ended) return
        try {
            signaling.renew(session)
        } catch (error: CallSignaling.StatusError) {
            if (error.status in listOf(401, 403, 410)) finish(error)
        } catch (_: java.io.IOException) {
            // The next heartbeat retries a temporary network failure.
        } catch (error: Exception) {
            finish(error)
        }
    }

    private fun finish(error: Exception?) {
        if (ended) return
        ended = true
        registration?.remove()
        registration = null
        try {
            onEnded(error)
        } finally {
            // The server checks the session ID, so this cannot end a replacement call.
            if (started) runCatching { signaling.leave(session) }
            synchronized(this) { worker.shutdownNow() }
        }
    }
}
