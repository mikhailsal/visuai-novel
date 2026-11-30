"""Return physical function spans using Python AST and Tree-sitter Bash."""

import ast
import json
import sys
from typing import TypedDict

from tree_sitter import Language, Node, Parser
from tree_sitter_bash import language as bash_language


class FunctionSpan(TypedDict):
    name: str
    start: int
    end: int


def python_functions(text: str) -> list[FunctionSpan]:
    tree = ast.parse(text)
    functions: list[FunctionSpan] = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.AsyncFunctionDef, ast.FunctionDef)):
            assert node.end_lineno is not None
            functions.append(
                {
                    "name": node.name,
                    "start": node.lineno - 1,
                    "end": node.end_lineno - 1,
                }
            )
    return functions


def bash_functions(text: str) -> list[FunctionSpan]:
    parser = Parser(Language(bash_language()))
    tree = parser.parse(text.encode())
    functions: list[FunctionSpan] = []

    def visit(node: Node) -> None:
        if node.type == "function_definition":
            name = node.child_by_field_name("name")
            name_text = (
                name.text.decode()
                if name is not None and name.text is not None
                else "<anonymous>"
            )
            functions.append(
                {
                    "name": name_text,
                    "start": node.start_point.row,
                    "end": node.end_point.row,
                }
            )
        for child in node.children:
            visit(child)

    visit(tree.root_node)
    return functions


def main() -> None:
    parsed = []
    for item in json.load(sys.stdin):
        functions = (
            python_functions(item["text"])
            if item["language"] == "python"
            else bash_functions(item["text"])
        )
        parsed.append({"path": item["path"], "functions": functions})
    print(json.dumps(parsed))


if __name__ == "__main__":
    main()
