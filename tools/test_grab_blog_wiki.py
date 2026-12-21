#!/usr/bin/env python3
"""Wiki facts parser + cache-v2 tests for tools/grab-blog.py.

Runs standalone (`python3 tools/test_grab_blog_wiki.py`) and is also invoked
by the viewer unit test wrapper so CI gates parser changes.
"""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIX = ROOT / "tools" / "fixtures" / "wiki"


def load_grab_blog():
    spec = importlib.util.spec_from_file_location("grab_blog", ROOT / "tools" / "grab-blog.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


G = load_grab_blog()


def fixture(name):
    return json.loads((FIX / name).read_text(encoding="utf-8"))["wikitext"]


class ParserTests(unittest.TestCase):
    def test_ikuta_erika_graduate(self):
        f = G.parse_member_facts(fixture("ikuta_erika.json"))
        self.assertEqual(f["birthdate"], "1997-01-22")
        self.assertEqual(f["birthplace"], "Düsseldorf, North Rhine-Westphalia, Germany")
        self.assertEqual(f["hometown"], "Tokyo, Japan")
        self.assertEqual(f["blood_type"], "A")
        self.assertEqual(f["height_cm"], 160)
        self.assertEqual(f["generation"], "Nogizaka46 1st Generation")
        self.assertEqual(f["joined"], "2011-06-29")
        self.assertEqual(f["graduated"], "2021-12-31")
        self.assertEqual(f["active_years"], {"start": 2011, "end": 2021})
        self.assertEqual(f["teams"], ["1st Generation"])
        self.assertEqual(f["groups"], ["Nogizaka46"])
        self.assertEqual(f["agency"], "Ohta Pro")
        self.assertEqual(f["nicknames"], ["Ikuchan", "Ikutadon", "Erikasama", "Erika"])
        titles = [s["title"] for s in f["singles_a_sides"]]
        self.assertIn("Guru Guru Curtain", titles)
        self.assertEqual(len(titles), len(set(titles)))
        role = next(s["role"] for s in f["singles_a_sides"] if s["title"] == "Nandome no Aozora ka?")
        self.assertEqual(role, "Center")

    def test_yada_moeka_active(self):
        f = G.parse_member_facts(fixture("yada_moeka.json"))
        self.assertEqual(f["birthdate"], "2008-01-27")
        self.assertEqual(f["birthplace"], "Akita, Japan")
        self.assertEqual(f["blood_type"], "B")
        self.assertEqual(f["height_cm"], 161)
        self.assertEqual(f["joined"], "2025-02-06")
        self.assertEqual(f["active_years"], {"start": 2025, "end": None})
        self.assertNotIn("graduated", f)
        self.assertEqual(f["teams"], ["6th Generation"])
        self.assertEqual(f["agency"], "N46Div.")
        self.assertEqual(f["nicknames"], ["Yadachan"])
        sides = f["singles_a_sides"]
        self.assertEqual([s["title"] for s in sides], ["Biryani", "Zehi ni Oyobazu", "Kimi Loss"])
        self.assertEqual(sides[0]["role"], "WCenter with Setoguchi Mitsuki")
        self.assertEqual(sides[1]["role"], "Kyu Fukujin")
        self.assertIsNone(sides[2]["role"])

    def test_endo_hikari_transfer(self):
        f = G.parse_member_facts(fixture("endo_hikari.json"))
        self.assertEqual(f["birthdate"], "1999-04-17")
        self.assertEqual(f["height_cm"], 163.3)
        self.assertEqual(f["joined"], "2019-09-07")
        self.assertEqual(f["generation"], "2nd Generation / Sakamichi Kenshusei")
        self.assertEqual(f["groups"], ["Sakurazaka46", "Keyakizaka46", "Sakamichi Kenshusei"])
        self.assertEqual(f["agency"], "Seed & Flower")
        self.assertEqual(f["nicknames"], ["Hikarin", "Roichan"])
        self.assertEqual(f["singles_a_sides"][0]["title"], 'What\'s "KAZOKU"?')

    def test_nibu_akari_graduate(self):
        f = G.parse_member_facts(fixture("nibu_akari.json"))
        self.assertEqual(f["birthplace"], "Tochigi, Japan")
        self.assertEqual(f["hometown"], "Saitama, Japan")
        self.assertEqual(f["graduated"], "2025-01-29")
        self.assertEqual(f["active_years"], {"start": 2017, "end": 2024})
        self.assertEqual(f["groups"], ["Hinatazaka46", "Hiragana Keyakizaka46"])
        self.assertEqual(len(f["singles_a_sides"]), 12)
        center = next(s for s in f["singles_a_sides"] if s["title"] == "One choice")
        self.assertEqual(center["role"], "Center")

    def test_missing_optional_fields_are_omitted(self):
        f = G.parse_member_facts(fixture("yamada_momomi.json"))
        self.assertEqual(f["birthdate"], "2008-07-20")
        self.assertEqual(f["height_cm"], 164)
        for key in ("agency", "groups", "teams", "singles_a_sides", "graduated"):
            self.assertNotIn(key, f)
        self.assertEqual(f["nicknames"], ["Momochan"])
        # a member with only 4th-gen B-sides still parses no A-sides cleanly
        f2 = G.parse_member_facts(fixture("yamakawa_ui.json"))
        self.assertEqual(f2["singles_a_sides"][0]["title"], "The growing up train")
        self.assertEqual(f2["singles_a_sides"][0]["role"], "Sakura Nine")

    def test_malformed_infobox_line_is_tolerated(self):
        f = G.parse_member_facts(fixture("edge_malformed.json"))
        self.assertEqual(f["birthdate"], "2000-01-02")
        self.assertEqual(f["birthplace"], "Düsseldorf, North Rhine-Westphalia, Germany")
        self.assertEqual(f["height_cm"], 160.5)
        self.assertEqual(f["generation"], "3rd Generation")
        self.assertEqual(f["groups"], ["Nogizaka46", "Keyakizaka46"])
        self.assertEqual(f["graduated"], "2026-01-02")
        self.assertEqual(f["nicknames"], ["Test-kun", "Plain"])
        self.assertNotIn("agency", f)
        sides = f["singles_a_sides"]
        self.assertEqual([s["title"] for s in sides], ["Test Single", "Another Single", "Third Single"])
        self.assertEqual(sides[0]["role"], "Center")
        self.assertEqual(sides[1]["role"], "WCenter with Someone Else")
        self.assertIsNone(sides[2]["role"])

    def test_no_infobox_returns_empty(self):
        self.assertEqual(G.parse_member_facts("just text == History == * bullet"), {})


class CacheTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self._old_logs = G.LOGS
        self._old_fetch = G.fetch_json
        self._old_sleep = G.time.sleep
        G.LOGS = self.tmp
        G.time.sleep = lambda _s: None

    def tearDown(self):
        G.LOGS = self._old_logs
        G.fetch_json = self._old_fetch
        G.time.sleep = self._old_sleep
        self._tmp.cleanup()

    def _fake_fetch(self, calls):
        def fetch(url):
            calls.append(url)
            if "action=parse" in url:
                return {"parse": {"wikitext": {"*": "Members (1): [[Test Member]]"}}}
            return {
                "query": {
                    "pages": [
                        {
                            "title": "Test Member",
                            "revisions": [
                                {
                                    "revid": 42,
                                    "slots": {"main": {"content": fixture("edge_malformed.json")}},
                                }
                            ],
                        }
                    ]
                }
            }
        return fetch

    def test_v1_cache_recrawls_once_into_v2_and_reuses_cache(self):
        cache = self.tmp / "wiki-members-nogizaka46.json"
        cache.write_text(json.dumps({"Test Member": {"jp": "試験太郎", "img": "x.jpg"}}), encoding="utf-8")
        calls = []
        G.fetch_json = self._fake_fetch(calls)
        out = G.wiki_member_index("nogizaka46")
        self.assertEqual(len(calls), 2)  # roster + member batch
        self.assertNotIn("_meta", out)
        entry = out["Test Member"]
        self.assertEqual(entry["jp"], "試験太郎")
        self.assertEqual(entry["rev"], 42)
        self.assertEqual(entry["facts"]["birthdate"], "2000-01-02")
        saved = json.loads(cache.read_text(encoding="utf-8"))
        self.assertEqual(saved["_meta"]["v"], 2)
        self.assertIn("refreshed_at", saved["_meta"])

        calls.clear()
        G.fetch_json = lambda url: (_ for _ in ()).throw(AssertionError("should not fetch v2 cache"))
        out2 = G.wiki_member_index("nogizaka46")
        self.assertEqual(out2["Test Member"]["facts"]["blood_type"], "O")
        self.assertEqual(calls, [])

        calls2 = []
        G.fetch_json = self._fake_fetch(calls2)
        out3 = G.wiki_member_index("nogizaka46", refresh=True)
        self.assertEqual(len(calls2), 2)
        self.assertEqual(out3["Test Member"]["facts"]["height_cm"], 160.5)

    def test_missing_roster_page_does_not_write_cache(self):
        G.fetch_json = lambda url: (_ for _ in ()).throw(RuntimeError("offline"))
        out = G.wiki_member_index("nogizaka46")
        self.assertEqual(out, {})
        self.assertFalse((self.tmp / "wiki-members-nogizaka46.json").exists())


if __name__ == "__main__":
    unittest.main()
