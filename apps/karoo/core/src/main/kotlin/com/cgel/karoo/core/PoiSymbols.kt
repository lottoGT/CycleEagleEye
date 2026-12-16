package com.cgel.karoo.core

/** 地點的 symbol id 一律用 `poi-` 開頭，和車友的 `rider-` id 分開，ridersJob 不會收掉它們。 */
fun poiSymbolId(poi: Poi): String = "poi-${poi.id}"

/**
 * 把分類對應到圖示 key：8 種已知分類對應自己，認不得的分類回 [OTHER]（通用圖示）。
 * 伺服器端的分類是固定列舉，這裡的防呆是為了新分類上線時舊車錶不會崩掉。
 */
fun poiIconKey(category: String): String = when (category) {
    "convenience" -> category
    "fuel" -> category
    "water" -> category
    "toilet" -> category
    "bike_shop" -> category
    "police" -> category
    "train_station" -> category
    "favorite" -> category
    else -> OTHER
}

const val OTHER = "other"
