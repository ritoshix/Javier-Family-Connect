package app.javierconnect.calls

import java.net.URL
import java.util.UUID
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

/** Use from the call service's I/O dispatcher with a current Firebase ID token. */
class CallSignaling(private val idToken: () -> String) {
    data class Session(val callId: String, val sessionId: String)
    data class Participant(val uid: String, val sessionId: String)
    data class IceServer(val urls: List<String>, val username: String?, val credential: String?)

    fun newSession(): Session = Session("group_" + UUID.randomUUID(), UUID.randomUUID().toString())

    fun start(session: Session, video: Boolean = false) =
        membership("startCall", session, JSONObject().put("videoMode", video))

    fun join(session: Session) = membership("joinCall", session)
    fun renew(session: Session) = membership("renewCall", session)
    fun leave(session: Session) = membership("leaveCall", session)

    fun signal(session: Session, localUid: String, peer: Participant, sdp: String) =
        membership("signalPeer", session, JSONObject()
            .put("peerUid", peer.uid)
            .put("peerSessionId", peer.sessionId)
            .put("descriptionType", if (localUid < peer.uid) "offer" else "answer")
            .put("sdp", sdp))

    fun iceServers(): List<IceServer> {
        val response = post("push", JSONObject().put("action", "iceConfig"), 200)
        val servers = JSONObject(response).getJSONArray("iceServers")
        return List(servers.length()) { index ->
            val server = servers.getJSONObject(index)
            val array = server.optJSONArray("urls")
            val urls = if (array == null) listOf(server.getString("urls"))
                else List(array.length()) { array.getString(it) }
            IceServer(urls, server.optString("username").ifEmpty { null },
                server.optString("credential").ifEmpty { null })
        }
    }

    fun peerDocumentId(callId: String, local: Participant, remote: Participant): String {
        val (first, second) = if (local.uid < remote.uid) local to remote else remote to local
        return listOf(callId, first.uid, second.uid, first.sessionId, second.sessionId).joinToString("~")
    }

    private fun membership(action: String, session: Session, fields: JSONObject = JSONObject()) {
        fields.put("action", action).put("callId", session.callId).put("sessionId", session.sessionId)
        post("group-call", fields, 204)
    }

    private fun post(endpoint: String, body: JSONObject, expectedStatus: Int): String {
        val connection = URL("https://javier-connect.vercel.app/api/" + endpoint)
            .openConnection() as HttpsURLConnection
        try {
            connection.requestMethod = "POST"
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 10_000
            connection.readTimeout = 15_000
            connection.doOutput = true
            connection.setRequestProperty("Authorization", "Bearer " + idToken())
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            if (status != expectedStatus) throw StatusError(status)
            return if (status == 204) "" else connection.inputStream.bufferedReader().use { it.readText() }
        } finally {
            connection.disconnect()
        }
    }

    class StatusError(val status: Int) : Exception("Call request returned HTTP " + status)
}
