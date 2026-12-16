package com.cgel.karoo.data

import android.content.Context
import com.cgel.karoo.core.ContractJson
import com.cgel.karoo.core.Pairing
import com.cgel.karoo.core.PairingStore

/**
 * 配對資料（含 riderToken）存在 app 私有的 SharedPreferences，其他 app 讀不到；
 * manifest 關閉了 allowBackup，不會被備份出裝置。
 */
class SharedPrefsPairingStore(context: Context) : PairingStore {
    private val prefs = context.applicationContext.getSharedPreferences("cgel_pairing", Context.MODE_PRIVATE)

    override fun load(): Pairing? {
        val json = prefs.getString(KEY_PAIRING, null) ?: return null
        return runCatching { ContractJson.decodeFromString(Pairing.serializer(), json) }.getOrNull()
    }

    override fun save(pairing: Pairing?) {
        prefs.edit().apply {
            if (pairing == null) remove(KEY_PAIRING)
            else putString(KEY_PAIRING, ContractJson.encodeToString(Pairing.serializer(), pairing))
        }.commit()
    }

    override fun isEnded(eventId: String): Boolean =
        prefs.getStringSet(KEY_ENDED, emptySet())!!.contains(eventId)

    override fun markEnded(eventId: String) {
        val set = prefs.getStringSet(KEY_ENDED, emptySet())!!.toMutableSet()
        if (set.add(eventId)) prefs.edit().putStringSet(KEY_ENDED, set).commit()
    }

    /** 記住上次輸入的伺服器網址，下次配對不用重打 */
    override var lastServerUrl: String
        get() = prefs.getString(KEY_LAST_URL, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_LAST_URL, value).commit()
        }

    private companion object {
        const val KEY_PAIRING = "pairing"
        const val KEY_ENDED = "ended_event_ids"
        const val KEY_LAST_URL = "last_server_url"
    }
}
