package com.auv.core

import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

/** Pure list operations for the persisted keyword history (latest first, case-insensitive dedup). */
object SearchHistory {
    const val MAX_ENTRIES = 20
    private const val MAX_TERM_LENGTH = 60
    private val WHITESPACE_RE = Regex("""\s+""")
    private val codec = Json { ignoreUnknownKeys = true; isLenient = true }
    private val serializer = ListSerializer(String.serializer())

    fun sanitize(raw: String): String =
        WHITESPACE_RE.replace(raw.trim(), " ").take(MAX_TERM_LENGTH).trim()

    fun push(history: List<String>, term: String, max: Int = MAX_ENTRIES): List<String> {
        val clean = sanitize(term)
        if (clean.isEmpty()) return history.take(max)
        val rest = history.filterNot { it.equals(clean, ignoreCase = true) }
        return (listOf(clean) + rest).take(max.coerceAtLeast(1))
    }

    fun remove(history: List<String>, term: String): List<String> {
        val clean = sanitize(term)
        return history.filterNot { it.equals(clean, ignoreCase = true) }
    }

    fun decode(raw: String?, max: Int = MAX_ENTRIES): List<String> {
        if (raw.isNullOrBlank()) return emptyList()
        val parsed = runCatching { codec.decodeFromString(serializer, raw) }.getOrNull() ?: return emptyList()
        val out = ArrayList<String>(parsed.size)
        for (entry in parsed) {
            val clean = sanitize(entry)
            if (clean.isNotEmpty() && out.none { it.equals(clean, ignoreCase = true) }) out.add(clean)
            if (out.size >= max) break
        }
        return out
    }

    fun encode(history: List<String>): String = codec.encodeToString(serializer, history)
}

/** Keyword history persisted through a key/value backend (e.g. [AndroidSecretStore]). */
class SearchHistoryStore(
    private val read: (String) -> String?,
    private val write: (String, String) -> Unit,
    private val max: Int = SearchHistory.MAX_ENTRIES,
) {
    fun load(): List<String> = SearchHistory.decode(runCatching { read(KEY) }.getOrNull(), max)

    fun record(term: String): List<String> = save(SearchHistory.push(load(), term, max))

    fun remove(term: String): List<String> = save(SearchHistory.remove(load(), term))

    fun clear(): List<String> = save(emptyList())

    private fun save(list: List<String>): List<String> {
        runCatching { write(KEY, SearchHistory.encode(list)) }
        return list
    }

    companion object {
        const val KEY = "search_history_v1"
    }
}
