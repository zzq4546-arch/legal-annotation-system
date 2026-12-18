"""检查首条流程的 OpenAPI 和内联示例，无需启动应用。"""

import json
from pathlib import Path

import yaml
from jsonschema import Draft202012Validator, FormatChecker
from openapi_spec_validator import validate
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012


DOCS = Path(__file__).resolve().parents[1] / "docs"
OPENAPI = DOCS / "api" / "openapi.yaml"
GRAPH_SCHEMA = DOCS / "contracts" / "annotation-graph.schema.json"
HTTP_METHODS = {"get", "post", "put", "patch", "delete", "head", "options", "trace"}


def pointer(*parts):
    return "#/" + "/".join(part.replace("~", "~0").replace("/", "~1") for part in parts)


def resolve(spec, reference):
    node = spec
    for part in reference.removeprefix("#/").split("/"):
        node = node[part.replace("~1", "/").replace("~0", "~")]
    return node


def check_content_examples(spec, registry, content_parent, location):
    count = 0
    if "$ref" in content_parent:
        reference = content_parent["$ref"]
        location = tuple(reference.removeprefix("#/").split("/"))
        content_parent = resolve(spec, reference)
    for media_type, content in content_parent.get("content", {}).items():
        examples = [content["example"]] if "example" in content else []
        examples.extend(entry["value"] for entry in content.get("examples", {}).values())
        if not examples:
            continue
        schema_ref = pointer(*location, "content", media_type, "schema")
        validator = Draft202012Validator(
            {"$ref": OPENAPI.as_uri() + schema_ref},
            registry=registry,
            format_checker=FormatChecker(),
        )
        for example in examples:
            validator.validate(example)
        count += len(examples)
    return count


def check_replay_examples(spec):
    """核对首次提交、签发与对应的等价重试示例。"""
    ops = {operation["operationId"]: operation for path in spec["paths"].values()
           for method, operation in path.items() if method in HTTP_METHODS}
    for operation_id in ("submitDraft", "finalizeReview"):
        responses = ops[operation_id]["responses"]
        first = responses["201"]["content"]["application/json"]["example"]
        replay = responses["200"]["content"]["application/json"]["example"]
        if first != replay:
            raise ValueError(f"{operation_id} 的首次响应和重试响应示例必须描述同一资源。")
    return len(ops)


def main():
    spec = yaml.safe_load(OPENAPI.read_text(encoding="utf-8"))
    validate(spec, base_uri=OPENAPI.as_uri())
    graph = json.loads(GRAPH_SCHEMA.read_text(encoding="utf-8"))
    registry = Registry().with_resources([
        (OPENAPI.as_uri(), Resource.from_contents(spec, default_specification=DRAFT202012)),
        (GRAPH_SCHEMA.as_uri(), Resource.from_contents(graph)),
    ])
    example_count = 0
    for path, item in spec["paths"].items():
        for method, operation in item.items():
            if method not in HTTP_METHODS:
                continue
            location = ("paths", path, method)
            if "requestBody" in operation:
                example_count += check_content_examples(
                    spec, registry, operation["requestBody"], (*location, "requestBody")
                )
            for status, response in operation["responses"].items():
                example_count += check_content_examples(
                    spec, registry, response, (*location, "responses", status)
                )
    operations = check_replay_examples(spec)
    print(f"OpenAPI 检查通过，{operations} 个操作，{example_count} 次请求与响应示例校验。")


if __name__ == "__main__":
    main()
