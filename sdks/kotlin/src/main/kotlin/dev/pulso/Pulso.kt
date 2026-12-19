package dev.pulso

import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

typealias Sender = (URL, String) -> String

private fun post(url: URL, body: String): String {
    val connection = url.openConnection() as HttpURLConnection
    try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 15000
        connection.readTimeout = 15000
        connection.requestMethod = "POST"
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(body.toByteArray()) }
        check(connection.responseCode == 200)
        return connection.inputStream.bufferedReader().use { it.readText() }
    } finally { connection.disconnect() }
}

class Pulso(
    publicKey: String, endpoint: String, directory: File? = null,
    private val platform: String = "android", private val version: String? = null,
    private val send: Sender = ::post
) : AutoCloseable {
    private val base = endpoint.trimEnd('/')
    private val key = URLEncoder.encode(publicKey, "UTF-8")
    private val file = directory?.let { File(it,"pulso-$key.json") }
    private val worker = Executors.newSingleThreadScheduledExecutor { r -> Thread(r,"Pulso").apply { isDaemon=true } }
    private val queue = mutableListOf<JSONObject>()
    private fun id() = UUID.randomUUID().toString()
    private var anon = id()
    private var user: String? = null
    private var session = id()
    private var started = 0L
    private var enabled = true
    private var flags = JSONObject()

    init {
        val url = URL(base)
        require(publicKey.startsWith("pk_") && (url.protocol=="https" ||
            (url.protocol=="http" && url.host in listOf("localhost","127.0.0.1","10.0.2.2"))))
        val savedFile=file
        if (savedFile?.isFile == true) runCatching {
            val state = JSONObject(savedFile.readText())
            anon = state.getString("anon")
            val saved = state.getJSONArray("events")
            repeat(saved.length()) { queue.add(saved.getJSONObject(it)) }
        }
        worker.scheduleWithFixedDelay({ drain() },5,15,TimeUnit.SECONDS)
    }

    private fun persist() {
        val target=file ?: return
        runCatching {
            target.parentFile?.mkdirs()
            val tmp=File(target.path+".tmp")
            tmp.writeText(JSONObject().put("anon",anon).put("events",JSONArray(queue)).toString())
            check(tmp.renameTo(target))
        }
    }
    private fun context()=JSONObject().put("platform",platform).put("appVersion",version)
    private fun record(kind:String, fields:JSONObject) {
        if (!enabled) return
        if (started==0L) {
            started=System.currentTimeMillis()
            record("session_start",JSONObject())
        }
        val event = fields.put("kind",kind).put("id",id()).put("ts",System.currentTimeMillis())
            .put("sessionId",session).put("anonymousId",anon).put("userId",user).put("ctx",context())
        if (event.toString().toByteArray().size>18000) return
        queue.add(event)
        if(queue.size>500) queue.removeAt(0)
        persist()
        if(queue.size==50) drain()
    }
    private fun request(route:String,data:JSONObject)=JSONObject(send(URL("$base/v1/$route?key=$key"),data.toString()))
    private fun drain():Boolean = runCatching {
        while(enabled && queue.isNotEmpty()){
            val batch=queue.take(50)
            val sdk=JSONObject().put("name","pulso-kotlin").put("language","kotlin").put("version","0.1.0").put("protocol",1)
            val result=request("ingest",JSONObject().put("events",JSONArray(batch)).put("sdk",sdk))
            check(result.getInt("accepted")+result.getInt("rejected")==batch.size)
            queue.subList(0,batch.size).clear()
            persist()
        }
        true
    }.getOrDefault(false)
    private fun enqueue(block:()->Unit) {
        if (!worker.isShutdown) worker.execute { runCatching(block) }
    }
    fun track(name:String,props:Map<String,Any?> = emptyMap())=enqueue {
        record("track",JSONObject().put("name",name).put("props",JSONObject(props)))
    }
    fun screen(name:String)=enqueue { record("screen",JSONObject().put("name",name)) }
    fun metric(name:String,value:Double,unit:String="ms")=enqueue {
        record("perf",JSONObject().put("name",name).put("unit",unit).put("value",value))
    }
    fun captureException(error:Throwable)=enqueue {
        record("error",JSONObject().put("type",error.javaClass.simpleName).put("message",error.message.orEmpty().take(4000))
            .put("stack",error.stackTraceToString().take(10000)).put("fatal",false))
    }
    fun identify(userId:String,traits:Map<String,Any?> = emptyMap())=enqueue {
        if(user!=null && user!=userId) rotate()
        user=userId
        flags=JSONObject()
        record("identify",JSONObject().put("traits",JSONObject(traits)))
    }
    private fun rotate(){ user=null;anon=id();session=id();started=0;flags=JSONObject();persist() }
    fun reset()=enqueue { rotate() }
    fun linkRevenueCat(appUserId:String)=enqueue {
        record("alias",JSONObject().put("externalId",appUserId).put("provider","revenuecat"))
    }
    fun setConsent(granted:Boolean)=enqueue {
        enabled=granted
        if(!enabled){queue.clear();rotate()}
    }
    fun background()=enqueue {
        if(started!=0L) record("session_end",JSONObject().put("durationMs",System.currentTimeMillis()-started))
        started=0;session=id();drain()
    }
    fun refreshFlags():Future<Boolean> = worker.submit<Boolean> {
        enabled && runCatching {
            val ctx=context().put("anonymousId",anon).put("userId",user)
            flags=request("flags",JSONObject().put("context",ctx)).getJSONObject("flags")
            true
        }.getOrDefault(false)
    }
    fun flag(name:String):Future<Any?> = worker.submit<Any?> {flags.opt(name)}
    fun experiment(name:String):Future<String?> = worker.submit<String?> {
        val variant=flags.opt(name) as? String
        if (variant!=null) record("track",JSONObject().put("name","experiment_exposure")
            .put("props",JSONObject().put("experiment",name).put("variant",variant)))
        variant
    }
    fun feedback(message:String,kind:String="idea"):Future<Boolean> = worker.submit<Boolean> {
        enabled && runCatching { request("feedback",JSONObject().put("id",id()).put("kind",kind)
            .put("message",message).put("anonymousId",anon).put("userId",user)).has("id") }.getOrDefault(false)
    }
    fun flush():Future<Boolean> = worker.submit<Boolean> { drain() }
    override fun close(){ worker.shutdown() }
}
