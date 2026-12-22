"""
BreezyVoice 批次合成 V1 旁白（T-20261205-04 試配）。

照 BreezyVoice `single_inference.py` 的推論流程（正規化 → G2PW 標注罕用字／破音字注音 →
inference_zero_shot_no_normalize），但模型只載入一次、逐句計時，並存成 16-bit PCM WAV
（`render`／`v1proto-voice.ts` 的 WAV 讀取只支援 16-bit）。不修改 BreezyVoice 的任何程式。

必須用 BreezyVoice 自己的 .venv 執行，工作目錄切到 BreezyVoice（G2PWModel/ 用相對路徑）：
  ~/Projects/BreezyVoice/.venv/bin/python apps/video/scripts/breezyvoice/synth_v1.py \
      --jobs <jobs.json> --out <資料夾> [--model /Volumes/AI-SSD/models/tts/breezyvoice]

jobs.json：[{ "id": "S01-1", "text": "唸稿（可含 [:注音]）" }, ...]
輸出：<out>/<id>.wav（22050 Hz、16-bit、單聲道）與 <out>/results.json（每句合成秒數、音檔秒數、實際送進模型的注音唸稿）
"""
import argparse
import json
import os
import sys
import time

DEFAULT_BV_ROOT = os.path.expanduser("~/Projects/BreezyVoice")
DEFAULT_MODEL = "/Volumes/AI-SSD/models/tts/breezyvoice"
# BreezyVoice 內附的範例參考人聲（README／run_single_inference.sh 用的同一段）與它的逐字稿
DEFAULT_PROMPT_AUDIO = "data/example.wav"
DEFAULT_PROMPT_TEXT = (
    "在密碼學中，加密是將明文資訊改變為難以讀取的密文內容，使之不可讀的方法。"
    "只有擁有解密方法的對象，經由解密過程，才能將密文還原為正常可讀的內容。"
)
SAMPLE_RATE = 22050


def bracket_safe_normalize(text: str) -> str:
    """
    含 `[:注音]` 標記的句子改用這個最小正規化，不走 BreezyVoice 的 text_normalize_new：
    1. 這台沒裝 ttsfrd／WeTextProcessing（正規化是原文直通），但 text_normalize_new 仍會把每個
       「注音標記前那一段」的最後一個字砍掉（原本是要去掉正規化器補的結尾符號），
       結果「變成彈[:ㄉㄢ4]幕」會變成把注音標到「成」上；
    2. 標記後面接空白時（「卡魯[...] 和」），它的 replace_blank 會讀到字串尾端外而 IndexError。
    這裡只做它在這台機器上實際會做的事：去掉中文與中文之間的空白、句尾逗號換成句號。
    """
    import re

    t = text.strip()
    t = re.sub(r"(?<=[^\x00-\x7f\]]) +| +(?=[^\x00-\x7f\[])", "", t)
    t = re.sub(r"[，,]+$", "。", t)
    return t


def write_results(out_dir, args, torch, load_sec, results, only) -> None:
    """每合成完一句就寫一次 results.json（中途失敗也留得住已完成的句子）"""
    summary = {
        "engine": "BreezyVoice (MediaTek-Research/BreezyVoice-300M)",
        "model": args.model,
        "device": "cuda" if torch.cuda.is_available() else "cpu",
        "promptAudio": os.path.join(args.bv_root, args.prompt_audio),
        "promptText": args.prompt_text,
        "loadSec": round(load_sec, 1),
        "sampleRate": SAMPLE_RATE,
        "lines": list(results),
    }
    res_path = os.path.join(out_dir, "results.json")
    if only and os.path.exists(res_path):
        with open(res_path, encoding="utf-8") as f:
            prev = json.load(f)
        done = {r["id"] for r in results}
        summary["lines"] = [r for r in prev.get("lines", []) if r["id"] not in done] + list(results)
    with open(res_path, "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--jobs", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--bv-root", default=DEFAULT_BV_ROOT)
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--prompt-audio", default=DEFAULT_PROMPT_AUDIO)
    ap.add_argument("--prompt-text", default=DEFAULT_PROMPT_TEXT)
    ap.add_argument("--only", default="", help="只合成這些 id（逗號分隔）")
    args = ap.parse_args()

    jobs_path = os.path.abspath(args.jobs)
    out_dir = os.path.abspath(args.out)
    os.makedirs(out_dir, exist_ok=True)
    os.environ.setdefault("PYTHONUTF8", "1")
    os.chdir(args.bv_root)
    sys.path.insert(0, args.bv_root)
    sys.path.insert(0, os.path.join(args.bv_root, "third_party", "Matcha-TTS"))

    t_load = time.time()
    import torch  # noqa: E402
    import torchaudio  # noqa: E402
    from g2pw import G2PWConverter  # noqa: E402
    from cosyvoice.utils.file_utils import load_wav  # noqa: E402
    from single_inference import CustomCosyVoice, get_bopomofo_rare  # noqa: E402

    if os.getenv("BV_THREADS"):
        torch.set_num_threads(int(os.environ["BV_THREADS"]))
    cosyvoice = CustomCosyVoice(args.model)
    converter = G2PWConverter()
    prompt_speech_16k = load_wav(args.prompt_audio, 16000)
    prompt_norm = cosyvoice.frontend.text_normalize_new(args.prompt_text, split=False)
    prompt_bopomo = get_bopomofo_rare(prompt_norm, converter)
    load_sec = time.time() - t_load
    print(f"[breezy] 模型載入 {load_sec:.1f} 秒（torch threads {torch.get_num_threads()}）", flush=True)

    with open(jobs_path, encoding="utf-8") as f:
        jobs = json.load(f)
    only = {x for x in args.only.split(",") if x}
    results = []
    for job in jobs:
        if only and job["id"] not in only:
            continue
        t0 = time.time()
        if "[" in job["text"]:
            text = bracket_safe_normalize(job["text"])
        else:
            text = cosyvoice.frontend.text_normalize_new(job["text"], split=False)
        text_bopomo = get_bopomofo_rare(text, converter)
        output = cosyvoice.inference_zero_shot_no_normalize(text_bopomo, prompt_bopomo, prompt_speech_16k)
        speech = output["tts_speech"]
        synth_sec = time.time() - t0
        audio_sec = speech.shape[1] / SAMPLE_RATE
        wav = os.path.join(out_dir, f"{job['id']}.wav")
        torchaudio.save(wav, speech, SAMPLE_RATE, encoding="PCM_S", bits_per_sample=16)
        results.append(
            {
                "id": job["id"],
                "text": job["text"],
                "modelInput": text_bopomo,
                "synthSec": round(synth_sec, 2),
                "audioSec": round(audio_sec, 2),
                "file": os.path.basename(wav),
            }
        )
        write_results(out_dir, args, torch, load_sec, results, only)
        print(f"[breezy] {job['id']:<16} 合成 {synth_sec:5.1f} 秒 → 音檔 {audio_sec:4.1f} 秒  {text_bopomo}", flush=True)

    write_results(out_dir, args, torch, load_sec, results, only)
    total = sum(r["synthSec"] for r in results)
    audio = sum(r["audioSec"] for r in results)
    print(f"[breezy] 共 {len(results)} 句，合成 {total:.1f} 秒、音檔 {audio:.1f} 秒 → {out_dir}", flush=True)


if __name__ == "__main__":
    main()
