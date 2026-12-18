"""使用现有样例和内存副本测试 M0-01。"""

import unittest
from copy import deepcopy

from scripts.check_sample import SampleError, check_sample, load_contracts, validate_graph


class SampleTests(unittest.TestCase):
    def setUp(self):
        self.document, self.graph, self.schema = load_contracts()

    def validate(self):
        return validate_graph(self.document, self.graph, self.schema)

    def use_short_document(self, text, end):
        self.document["text"] = text
        self.document["reasoning_span"] = {"start": 0, "end": end}
        self.graph["spans"] = self.graph["spans"][:1]
        self.graph["relations"] = []

    def test_guide_example(self):
        # 区间的展示顺序由原文位置决定，与数组存放顺序无关。
        self.graph["spans"].reverse()
        report = check_sample(self.document, self.graph, self.schema)
        self.assertEqual(report, [
            "通过，13 个命题、10 条关系、2 个论证单元。",
            "P5 [95, 105) SF  原告已依约提供劳务，",
            "R3 S(M(J(P4,P5),P2),P6)",
            "R7 S(M(J(P8,P6),P3),P9)",
        ])

    def test_invalid_uuid(self):
        self.graph["spans"][0]["id"] = "P1"
        with self.assertRaisesRegex(SampleError, "/spans/0/id"):
            self.validate()

    def test_wrong_number_of_support_arguments(self):
        self.graph["relations"][2]["args"].pop()
        with self.assertRaisesRegex(SampleError, "/relations/2/args"):
            self.validate()

    def test_valid_references_can_still_change_meaning(self):
        self.graph["relations"][2]["args"][1] = self.graph["spans"][6]["id"]
        with self.assertRaisesRegex(SampleError, "/relations/2 的展开式"):
            check_sample(self.document, self.graph, self.schema)

    def test_document_version_mismatch(self):
        self.document["id"] = self.graph["guide_version_id"]
        with self.assertRaisesRegex(SampleError, "/document_version_id"):
            self.validate()

    def test_span_outside_reasoning_range(self):
        # 区间仍在整份正文内，超出了可标注的裁判理由。
        self.document["reasoning_span"]["end"] -= 1
        with self.assertRaisesRegex(SampleError, "/spans/12.*越界"):
            self.validate()

    def test_overlapping_spans(self):
        self.graph["spans"][1]["start"] -= 1
        with self.assertRaisesRegex(SampleError, "/spans/1.*重叠"):
            self.validate()

    def test_utf16_after_emoji_and_supplementary_ideograph(self):
        self.use_short_document('甲🙂𠮷\n“乙”；', end=10)
        span = self.graph["spans"][0]
        span.update(start=5, end=10)
        self.assertEqual(self.validate()[span["id"]], '\n“乙”；')

    def test_utf16_split_surrogate_pair(self):
        self.use_short_document("甲🙂乙", end=4)
        self.graph["spans"][0].update(start=1, end=2)
        with self.assertRaisesRegex(SampleError, "/spans/0.*代理对"):
            self.validate()

    def test_duplicate_id_across_collections(self):
        self.graph["relations"][0]["id"] = self.graph["spans"][0]["id"]
        with self.assertRaisesRegex(SampleError, "/relations/0/id.*重复"):
            self.validate()

    def test_unknown_unit(self):
        self.graph["spans"][0]["unit_id"] = self.document["id"]
        with self.assertRaisesRegex(SampleError, "/spans/0/unit_id"):
            self.validate()

    def test_removed_nested_relation(self):
        self.graph["relations"].pop(0)
        with self.assertRaisesRegex(SampleError, "/relations/0/args/0.*悬空引用"):
            self.validate()

    def test_non_propositions_can_be_kept_but_not_used_as_arguments(self):
        for label in ("IS", "AS", "SS", "JG", "JD", "Non-O"):
            with self.subTest(label=label):
                graph = deepcopy(self.graph)
                span = graph["spans"][0]
                span.update(kind="non_proposition", label=label, unit_id=None)
                self.assertIn(span["id"], validate_graph(self.document, graph, self.schema))
                graph["relations"][2]["args"][1] = span["id"]
                with self.assertRaisesRegex(SampleError, "/relations/2/args/1.*非命题"):
                    validate_graph(self.document, graph, self.schema)

    def test_mutual_support_is_not_a_nesting_cycle(self):
        first, second = self.graph["spans"][:2]
        forward, backward = self.graph["relations"][:2]
        forward.update(type="S", args=[first["id"], second["id"]])
        backward.update(type="S", args=[second["id"], first["id"]])
        self.graph["relations"] = [forward, backward]
        self.validate()

    def test_relation_cannot_contain_itself(self):
        relation = self.graph["relations"][0]
        relation["args"][0] = relation["id"]
        with self.assertRaisesRegex(SampleError, "嵌套循环。R1 → R1"):
            self.validate()

    def test_cycle_in_nested_relations(self):
        self.graph["relations"][0]["args"][0] = self.graph["relations"][2]["id"]
        with self.assertRaisesRegex(SampleError, "嵌套循环。R1 → R2 → R3 → R1"):
            self.validate()


if __name__ == "__main__":
    unittest.main()
