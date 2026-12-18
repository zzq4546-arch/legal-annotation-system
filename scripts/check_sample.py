"""检查 docs/contracts 下的指南示例，并输出可对照的标注。"""

import json
import sys
from functools import cache
from graphlib import CycleError, TopologicalSorter
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker
from jsonschema.exceptions import SchemaError, ValidationError


CONTRACTS = Path(__file__).resolve().parents[1] / "docs" / "contracts"


class SampleError(ValueError):
    """样例检查失败，消息包含出错字段的位置。"""


def read_json(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise SampleError(f"{path.name}:{error.lineno}:{error.colno} JSON 格式错误。") from error
    except (OSError, UnicodeError) as error:
        raise SampleError(f"{path.name} 无法以 UTF-8 读取。{error}") from error


def load_contracts():
    return (
        read_json(CONTRACTS / "document.example.json"),
        read_json(CONTRACTS / "annotation-graph.example.json"),
        read_json(CONTRACTS / "annotation-graph.schema.json"),
    )


def validate_structure(graph, schema):
    try:
        Draft202012Validator.check_schema(schema)
        Draft202012Validator(schema, format_checker=FormatChecker()).validate(graph)
    except SchemaError as error:
        raise SampleError(f"annotation-graph.schema.json 结构错误。{error.message}") from error
    except ValidationError as error:
        path = "/" + "/".join(str(part) for part in error.absolute_path)
        raise SampleError(f"标注图 {path} 结构错误。{error.message}") from error


def document_boundaries(document):
    text = document.get("text") if isinstance(document, dict) else None
    if not isinstance(text, str):
        raise SampleError("正文 /text 应为字符串。")
    if document.get("offset_unit") != "utf16":
        raise SampleError("正文 /offset_unit 应为 utf16。")

    # Python 按 Unicode 码点切片。这里将 UTF-16 边界映射回 Python 切片的位置。
    offsets = {0: 0}
    offset = 0
    for index, char in enumerate(text, start=1):
        code_point = ord(char)
        if 0xD800 <= code_point <= 0xDFFF:
            raise SampleError("正文 /text 含单独的 UTF-16 代理项。")
        offset += 2 if code_point > 0xFFFF else 1
        offsets[offset] = index
    return offsets


def check_range(start, end, offsets, lower, upper, location):
    if not lower <= start < end <= upper:
        raise SampleError(f"{location} 区间 [{start}, {end}) 越界或为空，有效范围是 [{lower}, {upper})。")
    if start not in offsets or end not in offsets:
        raise SampleError(f"{location} 区间 [{start}, {end}) 切断了 UTF-16 代理对。")


def extract_spans(document, spans):
    offsets = document_boundaries(document)
    bounds = document.get("reasoning_span")
    if not isinstance(bounds, dict) or any(type(bounds.get(key)) is not int for key in ("start", "end")):
        raise SampleError("正文 /reasoning_span 需要整数 start 和 end。")
    lower, upper = bounds["start"], bounds["end"]
    check_range(lower, upper, offsets, 0, max(offsets), "正文 /reasoning_span")

    extracts = {}
    previous_end = lower
    # 用正文位置排序，保留 JSON 数组下标供报错定位。
    for index, span in sorted(enumerate(spans), key=lambda item: item[1]["start"]):
        start, end = span["start"], span["end"]
        location = f"标注图 /spans/{index}"
        check_range(start, end, offsets, lower, upper, location)
        if start < previous_end:
            raise SampleError(f"{location} 区间 [{start}, {end}) 与前一区间重叠。")
        extracts[span["id"]] = document["text"][offsets[start]:offsets[end]]
        previous_end = end
    return extracts


def check_unique_ids(graph):
    locations = {}
    for collection in ("units", "spans", "relations"):
        for index, item in enumerate(graph[collection]):
            item_id = item["id"]
            location = f"/{collection}/{index}/id"
            if item_id in locations:
                raise SampleError(f"标注图 {location} 与 {locations[item_id]} 的 ID 重复。")
            locations[item_id] = location


def check_unit_references(graph):
    unit_ids = {unit["id"] for unit in graph["units"]}
    for collection in ("spans", "relations"):
        for index, item in enumerate(graph[collection]):
            if item["unit_id"] is not None and item["unit_id"] not in unit_ids:
                raise SampleError(f"标注图 /{collection}/{index}/unit_id 引用了不存在的论证单元。")


def nested_relations(index, relation, span_kinds, relation_indexes):
    """逐个检查参数。返回被引用的关系 ID，命题作为叶子节点无需继续展开。"""
    nested = []
    for arg_index, target in enumerate(relation["args"]):
        location = f"标注图 /relations/{index}/args/{arg_index}"
        if target in relation_indexes:
            nested.append(target)
        elif target not in span_kinds:
            raise SampleError(f"{location} 悬空引用。找不到节点 {target}。")
        elif span_kinds[target] != "proposition":
            raise SampleError(f"{location} 只能引用命题或关系，当前目标是非命题或待标区间。")
    return nested


def check_relations(spans, relations):
    span_kinds = {span["id"]: span["kind"] for span in spans}
    relation_indexes = {relation["id"]: index for index, relation in enumerate(relations)}
    dependencies = {}
    for index, relation in enumerate(relations):
        dependencies[relation["id"]] = nested_relations(index, relation, span_kinds, relation_indexes)

    # 只检查关系嵌套中的循环。P1 支持 P2、P2 支持 P1 并不会构成嵌套环。
    try:
        TopologicalSorter(dependencies).prepare()
    except CycleError as error:
        cycle = " → ".join(f"R{relation_indexes[node] + 1}" for node in error.args[1])
        raise SampleError(f"标注图 /relations 存在嵌套循环。{cycle}") from error


def validate_graph(document, graph, schema):
    """校验并返回按原文顺序排列的 ID 到原文片段映射。"""
    validate_structure(graph, schema)
    extracts = extract_spans(document, graph["spans"])
    if graph["document_version_id"] != document.get("id"):
        raise SampleError("标注图 /document_version_id 与正文 /id 不一致。")
    check_unique_ids(graph)
    check_unit_references(graph)
    check_relations(graph["spans"], graph["relations"])
    return extracts


def relation_expressions(proposition_ids, relations):
    """已确认无环后，按显示编号展开指南指定的两条关系。"""
    names = {span_id: f"P{index}" for index, span_id in enumerate(proposition_ids, start=1)}
    relations_by_id = {relation["id"]: relation for relation in relations}

    @cache
    def expand(node_id):
        if node_id in names:
            return names[node_id]
        relation = relations_by_id[node_id]
        arguments = ",".join(expand(arg) for arg in relation["args"])
        return f'{relation["type"]}({arguments})'

    for index, expected in ((2, "S(M(J(P4,P5),P2),P6)"), (6, "S(M(J(P8,P6),P3),P9)")):
        expression = expand(relations[index]["id"])
        if expression != expected:
            raise SampleError(f"标注图 /relations/{index} 的展开式应为 {expected}，实际为 {expression}。")
        yield f"R{index + 1} {expression}"


def check_sample(document, graph, schema):
    """在通用字段检查之外，核对指南示例的数量、P5 和两条嵌套表达式。"""
    extracts = validate_graph(document, graph, schema)
    spans_by_id = {span["id"]: span for span in graph["spans"]}
    proposition_ids = [span_id for span_id in extracts if spans_by_id[span_id]["kind"] == "proposition"]
    relations = graph["relations"]
    counts = len(proposition_ids), len(relations), len(graph["units"])
    if counts != (13, 10, 2):
        raise SampleError(f"指南示例应有 13 个命题、10 条关系、2 个论证单元，实际为 {counts}。")

    p5 = proposition_ids[4]
    p5_span = spans_by_id[p5]
    if (p5_span["start"], p5_span["end"], p5_span["label"], extracts[p5]) != (
        95, 105, "SF", "原告已依约提供劳务，"
    ):
        raise SampleError("指南示例 P5 的区间、原文或标签与预期不符。")

    return [
        "通过，13 个命题、10 条关系、2 个论证单元。",
        f"P5 [95, 105) SF  {extracts[p5]}",
        *relation_expressions(proposition_ids, relations),
    ]


def main():
    try:
        print("\n".join(check_sample(*load_contracts())))
    except SampleError as error:
        print(f"检查失败。{error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
