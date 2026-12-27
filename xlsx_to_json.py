#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Dominion kártyaadatbázis konverter: Excel (.xlsx) -> UTF-8 JSON (cards.json)

Használat:
    python xlsx_to_json.py
    python xlsx_to_json.py --input masik.xlsx --output masik.json
    python xlsx_to_json.py --strict   # hibaként kezeli a hiányzó kapcsolódó ID-kat is

Előfeltétel:
    pip install openpyxl
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

try:
    from openpyxl import load_workbook
except ImportError:
    sys.exit(
        "Hiba: hiányzik az 'openpyxl' csomag.\n"
        "Telepítsd ezzel a paranccsal:\n"
        "    pip install openpyxl"
    )

# Alapértelmezett fájlnevek (a szkript saját mappájához képest)
BASE_DIR = Path(__file__).resolve().parent
DEFAULT_EXCEL_FILE = BASE_DIR / "dominion_kartyak.xlsx"
DEFAULT_SHEET_NAME = "Kártyák"
DEFAULT_OUTPUT_FILE = BASE_DIR / "cards.json"

# Excel oszlopfejléc (kisbetűsen) -> JSON kulcs
HEADER_MAP = {
    "kiegészítőazonosító": "exp_id",
    "kiadásazonosító": "edition",
    "típusazonosító": "cat_id",
    "kártyaazonosító": "card_id",
    "angol név": "name_en",
    "magyar név": "name_hu",
    "angol leírás": "desc_en",
    "magyar leírás": "desc_hu",
    "altípusok (en)": "types_en",
    "altípusok (hu)": "types_hu",
    "költség": "cost",
    "kapcsolódó id-k": "related_ids",
    "státusz": "status",
}

REQUIRED_KEYS = (
    "exp_id",
    "edition",
    "cat_id",
    "card_id",
    "name_en",
    "name_hu",
    "desc_en",
    "desc_hu",
)


def configure_console_utf8() -> None:
    """Biztosítja a magyar ékezetes karakterek hibátlan kiírását Windows konzolon is."""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass


def clean_text(value) -> str:
    if value is None:
        return ""
    return str(value).replace("\r\n", "\n").replace("\r", "\n").strip()


def format_card_id(value) -> str:
    if isinstance(value, bool) or value is None:
        return ""
    if isinstance(value, (int, float)) and float(value).is_integer():
        return f"{int(value):03d}"
    text = clean_text(value)
    return text.zfill(3) if text.isdigit() else text


def format_cost(value) -> str:
    """Számként vagy vegyes szövegként (pl. '4D', '2+P') tárolt költség egységesítése."""
    if value is None or isinstance(value, bool):
        return ""
    if isinstance(value, (int, float)) and float(value).is_integer():
        return str(int(value))
    return clean_text(value)


def parse_related_ids(raw: str) -> list[str]:
    if not raw:
        return []
    result: list[str] = []
    seen: set[str] = set()
    for part in raw.split(";"):
        ref = part.strip().upper()
        if ref and ref not in seen:
            seen.add(ref)
            result.append(ref)
    return result


def convert_excel_to_json(
    excel_file: Path,
    sheet_name: str,
    output_file: Path,
    strict: bool = False,
) -> int:
    if not excel_file.exists():
        print(f"Hiba: nem található a bemeneti Excel-fájl: {excel_file}", file=sys.stderr)
        return 1

    wb = load_workbook(excel_file, data_only=True)
    if sheet_name in wb.sheetnames:
        ws = wb[sheet_name]
    else:
        print(
            f"Figyelmeztetés: nem található '{sheet_name}' munkalap; "
            f"az aktív munkalap ('{wb.active.title}') kerül beolvasásra."
        )
        ws = wb.active

    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        print("Hiba: üres a munkalap.", file=sys.stderr)
        return 1

    header_row = [clean_text(h).lower() for h in rows[0]]
    col_indices: dict[str, int] = {}
    for idx, header in enumerate(header_row):
        if header in HEADER_MAP:
            col_indices[HEADER_MAP[header]] = idx

    missing_required = [k for k in REQUIRED_KEYS if k not in col_indices]
    if missing_required:
        print(
            "Hiba: hiányzó kötelező oszlop(ok): " + ", ".join(missing_required),
            file=sys.stderr,
        )
        return 1

    cards: list[dict] = []
    seen_ids: set[str] = set()
    errors: list[str] = []
    warnings: list[str] = []

    for row_num, row in enumerate(rows[1:], start=2):
        # Teljesen üres sorok kihagyása
        if not any(cell is not None and str(cell).strip() != "" for cell in row):
            continue

        def raw_cell(key: str):
            idx = col_indices.get(key)
            if idx is None or idx >= len(row):
                return None
            return row[idx]

        def get(key: str) -> str:
            return clean_text(raw_cell(key))

        exp_id = get("exp_id")  # Olvasható név megőrzése (pl. 'BaseGame', 'DarkAges')
        edition = get("edition").upper()
        cat_id = get("cat_id").upper()
        card_id = format_card_id(raw_cell("card_id"))

        missing_cells = []
        for req_key in REQUIRED_KEYS:
            val = card_id if req_key == "card_id" else (
                exp_id if req_key == "exp_id" else (
                    edition if req_key == "edition" else (
                        cat_id if req_key == "cat_id" else get(req_key)
                    )
                )
            )
            if not val:
                missing_cells.append(req_key)

        if missing_cells:
            errors.append(
                f"{row_num}. sor: üres kötelező mező(k): {', '.join(missing_cells)}"
            )
            continue

        # Azonosító ellenőrzése szóköz és '&' ellen (QR-kód URL-biztonság)
        if any(ch.isspace() or ch in "&?,=" for ch in exp_id):
            warnings.append(
                f"{row_num}. sor: a kiegészítőazonosító ('{exp_id}') szóközt vagy speciális "
                "karaktert tartalmaz – az URL-ben kódolva fog szerepelni."
            )

        full_id = f"{exp_id.upper()}_{edition}_{cat_id}_{card_id}"
        if full_id in seen_ids:
            errors.append(f"{row_num}. sor: duplikált egyedi azonosító: {full_id}")
            continue
        seen_ids.add(full_id)

        card = {
            "id": full_id,
            "exp_id": exp_id,
            "edition": edition,
            "cat_id": cat_id,
            "card_id": card_id,
            "name_en": get("name_en"),
            "name_hu": get("name_hu"),
            "desc_en": get("desc_en"),
            "desc_hu": get("desc_hu"),
            "cost": format_cost(raw_cell("cost")),
            "types_en": get("types_en"),
            "types_hu": get("types_hu"),
            "related_ids": parse_related_ids(get("related_ids")),
        }

        if "status" in col_indices:
            status = get("status")
            card["status"] = status
            if status.lower() != "ellenőrizve":
                warnings.append(
                    f"{row_num}. sor ({full_id}): státusz = '{status or 'üres'}'"
                )

        cards.append(card)

    # Kapcsolódó ID-k érvényességének ellenőrzése
    for card in cards:
        for ref_id in card["related_ids"]:
            if ref_id not in seen_ids:
                msg = f"{card['id']}: nem létező related_id hivatkozás: {ref_id}"
                if strict:
                    errors.append(msg)
                else:
                    warnings.append(msg)

    if errors:
        print("HIBÁK (az export leállt, a JSON nem lett felülírva):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    output_file.parent.mkdir(parents=True, exist_ok=True)
    output_file.write_text(
        json.dumps(cards, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    exp_counts = Counter(c["exp_id"] for c in cards)
    cat_counts = Counter(c["cat_id"] for c in cards)
    status_counts = Counter(c.get("status", "nincs megadva") for c in cards)

    print(f"Sikeres export: {len(cards)} lap -> {output_file}")
    print("  Kiegészítők:", ", ".join(f"{k}: {v}" for k, v in exp_counts.items()))
    print("  Típusok:    ", ", ".join(f"{k}: {v}" for k, v in cat_counts.items()))
    if "status" in col_indices:
        print("  Státusz:    ", ", ".join(f"{k}: {v}" for k, v in status_counts.items()))

    if warnings:
        draft_count = sum(1 for w in warnings if "státusz =" in w)
        other_warnings = [w for w in warnings if "státusz =" not in w]
        if other_warnings:
            print(f"\nFigyelmeztetések ({len(other_warnings)} db):")
            for w in other_warnings:
                print(f"  - {w}")
        if draft_count:
            print(
                f"\nMegjegyzés: {draft_count} lap még nincs 'Ellenőrizve' státuszban "
                "(ettől függetlenül bekerült a JSON-be)."
            )

    return 0


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Dominion Excel -> UTF-8 JSON (cards.json) konverter"
    )
    parser.add_argument(
        "-i", "--input", type=Path, default=DEFAULT_EXCEL_FILE,
        help="Bemeneti .xlsx fájl (alapértelmezett: dominion_kartyak.xlsx)"
    )
    parser.add_argument(
        "-s", "--sheet", type=str, default=DEFAULT_SHEET_NAME,
        help="Munkalap neve (alapértelmezett: Kártyák)"
    )
    parser.add_argument(
        "-o", "--output", type=Path, default=DEFAULT_OUTPUT_FILE,
        help="Kimeneti JSON fájl (alapértelmezett: cards.json)"
    )
    parser.add_argument(
        "--strict", action="store_true",
        help="Hibaként kezeli a nem létező Kapcsolódó ID-kat."
    )
    return parser.parse_args()


def main() -> int:
    configure_console_utf8()
    args = parse_args()
    return convert_excel_to_json(
        excel_file=args.input,
        sheet_name=args.sheet,
        output_file=args.output,
        strict=args.strict,
    )


if __name__ == "__main__":
    raise SystemExit(main())
