#!/usr/bin/env python3
"""Pure parser tests for tools/fetch-wiki-songs.py (no network)."""
import importlib.util
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("fetch_wiki_songs", ROOT / "tools" / "fetch-wiki-songs.py")
S = importlib.util.module_from_spec(spec)
spec.loader.exec_module(S)


class SongParserTests(unittest.TestCase):
    def test_canonical_strips_song_disambiguator_only(self):
        self.assertEqual(S.canonical_page_title("Actually... (Song)"), "Actually...")
        self.assertEqual(S.canonical_page_title("Actually..."), "Actually...")
        self.assertEqual(S.canonical_page_title("Song of Songs"), "Song of Songs")

    def test_bullet_and_definition_infobox_styles(self):
        wt = """'''Henshuu''' <small>(編集)</small> is a coupling song.
== Information ==
*'''Artist''': [[Nogizaka46]]
*'''Japanese title''': 編集
*'''Romaji title''': Henshuu
*'''English title''': Compilation
"""
        rec = S.parse_song_page("Henshuu", wt)
        self.assertEqual(rec, {"title": "Henshuu", "jp": ["編集"]})

        wt2 = """'''Yada''' <small>(やだ)</small> is a song.
==Information==
;Artist
:[[Nogizaka46]]
;Kanji Title
:やだ
;Romaji Title
:Yada
"""
        self.assertEqual(S.parse_song_page("Yada", wt2)["jp"], ["やだ"])

    def test_title_nihongo_with_slash_is_not_split_in_japanese(self):
        wt = """'''Yuuhi 1/3''' is a song.
==Information==
* '''Title:''' {{nihongo|Yuuhi 1/3|夕陽1/3|Sunset 1/3}}
"""
        rec = S.parse_song_page("Yuuhi 1/3", wt)
        self.assertEqual(rec["jp"], ["夕陽1/3"])

    def test_lead_nihongo_placeholder_and_small_parenthetical_fallback(self):
        wt = """'''{{nihongo|'''{{PAGENAME}}'''|人はなぜ走るのか?|Why does a person run?}}''' is a song."""
        self.assertEqual(S.parse_song_page("Hito wa Naze Hashiru no ka?", wt)["jp"], ["人はなぜ走るのか?"])
        wt2 = """'''Guru Guru Curtain''' <small>(ぐるぐるカーテン)</small> is the main song."""
        self.assertEqual(S.parse_song_page("Guru Guru Curtain (Song)", wt2), {"title": "Guru Guru Curtain", "jp": ["ぐるぐるカーテン"]})

    def test_infobox_japanese_field_beats_lead_parenthetical(self):
        wt = """'''Kimi ni Yarareta!''' <small>(君と生きる)</small> is a song.
*'''Japanese title''': 君にやられた！
*'''Romaji title''': Kimi ni Yarareta!
"""
        self.assertEqual(S.parse_song_page("Kimi ni Yarareta!", wt)["jp"], ["君にやられた！"])


if __name__ == "__main__":
    unittest.main()
