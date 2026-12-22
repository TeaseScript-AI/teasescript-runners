import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import baseTest from "node:test";
import { parse } from "../../../src/parser.js";
import { validateSemantics } from "../../../src/semantic.js";
import { playContinued } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("nested statements parse, check and lower on a constrained stack", () => {
  const module = (path: string) =>
    JSON.stringify(new URL(`../../../src/${path}`, import.meta.url).href);
  const compiler = new URL("../../../src/compiler/compile-program.js", import.meta.url).href;
  const script = String.raw`
    import assert from 'node:assert/strict';
    import {parse} from ${module("parser.js")};
    import {validateSemantics} from ${module("semantic.js")};
    import {validateInstructionPlan} from ${module("plan/validation.js")};
    import {compileSource} from ${module("compiler.js")};
    import {compileStableProgram} from ${JSON.stringify(compiler)};
    // One depth well beyond the old guard proves stack safety; a smaller depth adds no failure mode.
      // The public compile refuses each nested family past the type checker's statement nesting (TSC012, V30 §13). The
      // else-if chain's public compile is not asserted: RESOURCE-LIMITS' compiler.core-statement-nesting counts each link.
    const depth=1024;
    for (const family of ['if','else','else if','repeat','for','while','function','mixed']) {
      let prefix='',suffix='';
      for (let level=0;level<depth;level++) {
        const kind=(family==='mixed'||family==='function')?['if','repeat','for','while'][level%4]:family;
        let open,close='}\n';
        switch(kind) {
          case 'if': open='if true {\n';break;
          case 'else': open='if false {} else {\n';break;
          case 'else if': open='if false {} else ';close='';break;
          case 'repeat': open='repeat 1 {\n';break;
          case 'for': open='for item'+level+' in [1] {\n';break;
          case 'while': open='while true {\n';close='break\n}\n';break;
        }
        prefix+=open;suffix=close+suffix;
      }
      let body='result=randomInteger(1..9)\nwait 1 s\nsay result, instant\n';
      if(family==='else if') body='if true {\n'+body+'}\n';
      let source='let result=0\n'+prefix+body+suffix+'say "done", instant\nexit';
      if(family==='function') source='let result=0\nfunction work {\n'+prefix+body+suffix+'return result\n}\nlet answer=work()\nsay answer, instant\nexit';
      let stage='parse';
      try {
        const parsed=parse(source);assert.deepEqual(parsed.diagnostics,[]);
        stage='semantics';assert.deepEqual(validateSemantics(parsed.program).diagnostics,[]);
        stage='lowering';const plan=compileStableProgram(parsed.program);
        stage='external plan validation';assert.equal(validateInstructionPlan(plan).valid,true);
          stage='public compilation';if(family!=='else if')assert.deepEqual(compileSource(source).diagnostics.map(d=>d.code),['TSC012']);
      } catch(error) {throw Error(family+':'+depth+' first failed '+stage,{cause:error});}
    }
    // Deep parser recovery and rejected scope paths also finish without native failure.
    // Only the root diagnostic is fixed: the missing '}' at EOF. Further unwinding may improve but stays
    // structured, in range and deterministic.
    const malformedSource='if true {\n'.repeat(depth)+'let value=1';
    const malformed=parse(malformedSource);
    const compact=d=>[d.code,d.span.start.offset,d.span.end.offset];
    assert.deepEqual(compact(malformed.diagnostics[0]),['TSP007',malformedSource.length,malformedSource.length]);
    for (const d of malformed.diagnostics) {
      assert.match(d.code,/^TSP[0-9]{3}$/u);
      assert.ok(0<=d.span.start.offset&&d.span.start.offset<=d.span.end.offset&&d.span.end.offset<=malformedSource.length);
    }
    assert.deepEqual(parse(malformedSource).diagnostics.map(compact),malformed.diagnostics.map(compact));
    const badScope=parse('let outer=1\n'+'if true {\n'.repeat(depth)+'let outer=2\nmissing=outer\n'+'}\n'.repeat(depth));
    assert.deepEqual(validateSemantics(badScope.program).diagnostics.map(diagnostic=>diagnostic.code),['TSV001','TSV003']);
    const nestedFunctions=parse('function nested {\n'.repeat(depth)+'return 1\n'+'}\n'.repeat(depth));
    assert.deepEqual(nestedFunctions.diagnostics,[]);
    assert.deepEqual(validateSemantics(nestedFunctions.program).diagnostics.map(diagnostic=>diagnostic.code),['TSV016']);
    console.log('all statement stages passed');
  `;
  const child = spawnSync(
    process.execPath,
    ["--stack-size=256", "--input-type=module", "--eval", script],
    { encoding: "utf8", timeout: 60_000, maxBuffer: 256 * 1024 },
  );
  assert.equal(child.error, undefined);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), "all statement stages passed");
});

test("statement continuations preserve branches, bindings, loop control, returns, and RNG order", async () => {
  const result = await playContinued(
    [
      "let order=[]",
      "function mark(x) {order.add(x)\nreturn x}",
      "function work(n=mark(2)) {",
      "repeat n {",
      "for item in [1,2,3] {",
      "if item==2 {continue} else if item==3 {break} else {let local=mark(item)\nwait 1 ms}",
      "}",
      "}",
      "let remaining=2",
      "while mark(remaining)>0 {remaining=remaining-1\nwait 1 ms\nif remaining==0 {return randomInteger(1..9)}}",
      "return 99",
      "}",
      "let value=work()",
      "if false {mark(99)} else {let sibling=mark(7)}",
      "if true {let sibling=mark(8)}",
      "say order.length",
      "for entry in order {say entry}",
      "say value",
      "exit",
    ].join("\n"),
    // The branch of `if false` never runs.
    { scenarioName: "statement continuations", seed: 42, warnings: ["TSV078", "TSV065"] },
  );
  assert.deepEqual(result.said, ["7", "2", "1", "1", "2", "1", "7", "8", "1"]);
});

test("block diagnostics retain lexical scope and loop/function context", () => {
  const source =
    "let outer=1\nif true {let outer=2\nlet local=1}\nlocal=2\nbreak\nfunction work {while true {break}\ncontinue\nreturn outer}";
  const parsed = parse(source);
  assert.deepEqual(parsed.diagnostics, []);
  const diagnostics = validateSemantics(parsed.program).diagnostics;
  assert.deepEqual(
    diagnostics.map((diagnostic) => diagnostic.code),
    ["TSV001", "TSV003", "TSV008", "TSV008"],
  );
  assert.deepEqual(
    diagnostics.map((diagnostic) =>
      source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
    ),
    ["outer", "local", "break", "continue"],
  );
});
