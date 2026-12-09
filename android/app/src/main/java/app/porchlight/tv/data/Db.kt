package app.porchlight.tv.data

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper

/**
 * One SQLite database in the app's private storage. The library tables (items, shows) are rebuilt
 * beside the old ones and swapped in at the end of a refresh. TMDB details, favourites and progress
 * live in their own tables and survive refreshes.
 *
 * Version 2 (TV 1.1.0) adds what sync and profiles need: removed favourites (unfav), titles removed
 * from Continue watching (gone), the profiles, and the stash, where the favourites and progress of
 * the profiles not in use wait until someone switches to them.
 */
class Db(context: Context) : SQLiteOpenHelper(context, "porchlight.db", null, 2) {
    init { setWriteAheadLoggingEnabled(true) }

    override fun onCreate(db: SQLiteDatabase) {
        createLibraryTables(db, "")
        db.execSQL("CREATE TABLE meta(key TEXT PRIMARY KEY, tmdb INTEGER, poster TEXT, backdrop TEXT, genres TEXT, rating REAL, year INTEGER, overview TEXT, at INTEGER)")
        db.execSQL("CREATE INDEX meta_tmdb ON meta(tmdb)")
        db.execSQL("CREATE TABLE genres(kind TEXT, id INTEGER, name TEXT, PRIMARY KEY(kind, id))")
        db.execSQL("CREATE TABLE trending(kind TEXT, rank INTEGER, tmdb INTEGER, PRIMARY KEY(kind, rank))")
        db.execSQL("CREATE TABLE favourites(id TEXT PRIMARY KEY, at INTEGER)")
        db.execSQL("CREATE TABLE progress(id TEXT PRIMARY KEY, pos INTEGER, dur INTEGER, done INTEGER, at INTEGER)")
        db.execSQL("CREATE TABLE kv(k TEXT PRIMARY KEY, v TEXT)")
        createSyncTables(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) createSyncTables(db)
    }

    private fun createSyncTables(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE IF NOT EXISTS unfav(id TEXT PRIMARY KEY, at INTEGER)")
        db.execSQL("CREATE TABLE IF NOT EXISTS gone(id TEXT PRIMARY KEY, at INTEGER)")
        db.execSQL("CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY, name TEXT, ord INTEGER)")
        // kind: p progress, f favourite, u removed favourite, g removed from Continue watching.
        db.execSQL("CREATE TABLE IF NOT EXISTS stash(profile TEXT, kind TEXT, id TEXT, pos INTEGER, dur INTEGER, done INTEGER, at INTEGER)")
    }

    val db: SQLiteDatabase get() = writableDatabase

    fun get(k: String): String? = db.rawQuery("SELECT v FROM kv WHERE k=?", arrayOf(k)).use { if (it.moveToFirst()) it.getString(0) else null }
    fun put(k: String, v: String?) {
        if (v == null) db.delete("kv", "k=?", arrayOf(k))
        else db.insertWithOnConflict("kv", null, ContentValues().apply { put("k", k); put("v", v) }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    inline fun <T> tx(block: SQLiteDatabase.() -> T): T {
        val d = db
        d.beginTransactionNonExclusive()
        try {
            val r = d.block()
            d.setTransactionSuccessful()
            return r
        } finally {
            d.endTransaction()
        }
    }

    companion object {
        // kind: 0 live, 1 movie, 2 episode. show/show_id/season/episode only for episodes.
        fun createLibraryTables(db: SQLiteDatabase, suffix: String) {
            db.execSQL(
                "CREATE TABLE items$suffix(id TEXT PRIMARY KEY, kind INTEGER, name TEXT, url TEXT, logo TEXT, grp TEXT, " +
                    "show TEXT, show_id TEXT, season INTEGER, episode INTEGER, ord INTEGER, y_name INTEGER, y_group INTEGER, " +
                    "sort_key TEXT, meta_key TEXT)"
            )
            db.execSQL(
                "CREATE TABLE shows$suffix(id TEXT PRIMARY KEY, name TEXT, logo TEXT, grp TEXT, count INTEGER, ord INTEGER, " +
                    "y_name INTEGER, y_group INTEGER, sort_key TEXT, meta_key TEXT)"
            )
        }

        fun indexLibraryTables(db: SQLiteDatabase, table: String, tag: String) {
            db.execSQL("CREATE INDEX ix_kind_$tag ON items$table(kind, ord)")
            db.execSQL("CREATE INDEX ix_show_$tag ON items$table(show_id, season, episode)")
            db.execSQL("CREATE INDEX ix_meta_$tag ON items$table(meta_key)")
            db.execSQL("CREATE INDEX ix_smeta_$tag ON shows$table(meta_key)")
        }
    }
}

fun Cursor.str(i: Int): String = if (isNull(i)) "" else getString(i)
fun Cursor.int(i: Int): Int = if (isNull(i)) 0 else getInt(i)
fun Cursor.long(i: Int): Long = if (isNull(i)) 0L else getLong(i)
fun Cursor.dbl(i: Int): Double = if (isNull(i)) 0.0 else getDouble(i)
inline fun <T> Cursor.mapRows(f: (Cursor) -> T): List<T> = use { c -> val out = ArrayList<T>(c.count); while (c.moveToNext()) out.add(f(c)); out }
