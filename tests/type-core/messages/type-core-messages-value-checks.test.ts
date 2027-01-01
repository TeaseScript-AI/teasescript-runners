// The sentences word for word (#1437): the value checks that owe the runtime
// nothing.

import assert from "node:assert/strict";
import test from "node:test";
import { compileProject } from "../../../src/index.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { checkedResult } from "../../../src/type-inference/core/check-result/check-result.js";
import { coreMessage, messageSource } from "../../../src/type-inference/core/messages.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { main } from "../../helpers/type-core/type-core-messages-setup.js";

const cases: readonly (readonly [string, string, readonly string[]])[] = [
  [
    "TSV011 repeat count",
    'repeat -2 { say "a" }\n',
    [
      "E TSV011: A repeat count must be a whole number (integer) of at least 0, but this is -2. Check that it is at least 0 first.",
    ],
  ],
  [
    "TSV043 conversion",
    'let n = toInteger("x")\nsay n\n',
    [
      'E TSV043: toInteger(...) cannot convert text (string) "x" to a whole number (integer). The text must be a number such as 2.5 or -3.',
    ],
  ],
  [
    "TSV046 empty range loop",
    "for i in 3..1 { say i }\n",
    [
      "W TSV046: This range contains no numbers, so the loop never runs: a range never counts down. Write '1..3' to count up.",
    ],
  ],
  [
    "TSV046 empty range toList",
    "let xs = (3..1).toList()\nsay xs\n",
    [
      "W TSV046: This range contains no numbers, so toList() returns []: a range never counts down. Write '1..3' to count up.",
    ],
  ],
  // (#5691: the single number by the bounds' values, their spelling kept)
  [
    "TSV046 single",
    "for i in 007..7 { say i }\n",
    [
      "W TSV046: This range contains no numbers, so the loop never runs: '007..7' excludes its end. Write '007..=7' for the single number 7.",
    ],
  ],
  // (#5691: a draw from a written range that holds no number plans, and stops the run when it draws, TSR041)
  [
    "TSV046 empty draw",
    "say randomInteger(3..=1)\n",
    [
      "W TSV046: This range contains no numbers, so randomInteger(...) stops the script when it draws: a range never counts down. Write '1..=3' to count up.",
    ],
  ],
  // (a bound an identity call gives is not written, V30 §6, though the analysis reads the call as parentheses, r4-452)
  [
    "TSV046 draw through an identity call",
    "function same(x) {\n  return x\n}\nsay randomInteger(same(7)..7)\n",
    [],
  ],
  [
    "TSV029 value error (object option value)",
    'let c = askChoice [{text: "x", value: {n: 1}}]\n',
    [
      "E TSV029: A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value, but '{n: 1}' is an object. Give the buttons text or number values, and pick the object from the answer.",
    ],
  ],
  [
    "TSV029 written text object",
    "let c = askChoice [{text: {n: 1}}]\nexit\n",
    [
      "E TSV029: A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value, but '{n: 1}' is an object. Give the buttons text or number values, and pick the object from the answer.",
    ],
  ],
  [
    "TSV029 held value object",
    'let w = {text: "t", value: {n: 1}}\nlet c = askChoice w, "b"\nexit\n',
    [
      "E TSV029: A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value, but 'w.value' is an object. Give the buttons text or number values, and pick the object from the answer.",
    ],
  ],
  [
    "TSV029 value error (text object)",
    'let w = {text: {n: 1}}\nlet c = askChoice w, "b"\n',
    [
      "E TSV029: A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value, but 'w.text' is an object. Give the buttons text or number values, and pick the object from the answer.",
    ],
  ],
  [
    "TSV029 held list of lists",
    'let w = [["a"]]\nlet c = askChoice w, "b"\nexit\n',
    [
      "W TSV029: A choice list element must be a choice value or a choice object { value?, text, background? }, but an element of 'w' may be a list here. If it is, the Tease stops with an error at this line.",
    ],
  ],
  [
    "TSV029 held value object on one way",
    'let w: object = {text: "t", value: 1}\nif hostValue == 1 {\n  w = {text: "t", value: {n: 1}}\n}\nlet c = askChoice w, "b"\nexit\n',
    [
      "W TSV029: A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value, but 'w.value' may be an object here. If it is, the Tease stops with an error at this line. Give the buttons text or number values, and pick the object from the answer. The value is set inside an 'if' or another branch, so which value reaches this line depends on which branch runs.",
    ],
  ],
  [
    "TSV029 held in list",
    'let w = {text: {n: 1}}\nlet c = askChoice [w, "b"]\nexit\n',
    [
      "E TSV029: A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value, but 'w.text' is an object. Give the buttons text or number values, and pick the object from the answer.",
      "E TSV044: This list mixes an object and text (string). A list holds one type. To allow both, declare it as '(object | string)[]'.",
    ],
  ],
  [
    "TSV029 value error (list)",
    'let c = askChoice [{text: "x", value: [1]}]\n',
    [
      "E TSV029: A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value, but '[1]' is a list. Give the buttons text or number values, and pick the list from the answer.",
    ],
  ],
  [
    "TSV029 value warning",
    'let c = askChoice [{text: "x", value: hostValue otherwise {n: 1}}]\n',
    [
      "W TSV029: A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value, but 'hostValue otherwise {n: 1}' may be an object here. If it is, the Tease stops with an error at this line. Give the buttons text or number values, and pick the object from the answer.",
    ],
  ],
  [
    "TSV029 value warning hostValue",
    'let c = askChoice [{text: "x", value: hostValue}]\n',
    [
      "W TSV029: A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
    ],
  ],
  [
    "TSV029 value warning beside a known button",
    'let c = askChoice [{text: "one", value: 1}, {text: "two", value: hostValue}][1], 2\nexit\n',
    [
      'W TSV029: A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value, but \'[{text: "one", value: 1}, {text: "two", value: hostValue}][1].value\' may be a value of another type here. If it is, the Tease stops with an error at this line. The value comes from outside the script, so its type is known only when the script runs.',
      "W TSV041: 'c' holds a whole number (integer), but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is a whole number (integer) first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
    ],
  ],
  [
    "TSV029 value warning within",
    'let c = askChoice dict{a: {text: "one", value: 1}, b: {text: "two", value: hostValue}}.values\nexit\n',
    [
      'W TSV029: A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value, but the value of an element of \'dict{a: {text: "one", value: 1}, b: {text: "two", value: hostValue}}.values\' may be a value of another type here. If it is, the Tease stops with an error at this line. The value comes from outside the script, so its type is known only when the script runs.',
      "W TSV041: 'c' holds a whole number (integer), but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is a whole number (integer) first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
    ],
  ],
  [
    "TSV029 entry",
    'let c = askChoice dict{"a": [1]}\n',
    [
      "E TSV029: Dict entry 'a': Each entry of a dict of buttons must be a button's text or a button object { text, background? }, but this is a list.",
    ],
  ],
  [
    "TSV029 entry warning within",
    'let d = dict{"a": [1]}\nd["b"] = [2]\nlet c = askChoice d, "b"\nexit\n',
    [
      "W TSV029: Each entry of a dict of buttons must be a button's text or a button object { text, background? }, but an entry of 'd' may be a list here. If it is, the Tease stops with an error at this line. 'd' gets its value from a list element or a part of another value.",
    ],
  ],
  [
    "TSV029 entry a variable holds",
    'let o = {text: [1]}\nlet c = askChoice dict{"a": o}\nexit\n',
    [
      "E TSV029: Dict entry 'a': Each entry of a dict of buttons must be a button's text or a button object { text, background? }, but the 'text' of this one is a list.",
    ],
  ],
  [
    "TSV029 entry of a changed dict",
    'let d = dict{"a": {text: [1]}}\nd["b"] = {text: [2]}\nlet c = askChoice d, "b"\nexit\n',
    [
      "W TSV029: Each entry of a dict of buttons must be a button's text or a button object { text, background? }, but the 'text' of an entry here may be a list. If it is, the Tease stops with an error at this line.",
    ],
  ],
  [
    "TSV041 a dict's key beside a number",
    'let d = dict{}\nd["a"] = "A"\nlet n = askChoice d, 5: "Five"\nexit\n',
    [
      "W TSV041: A dict's button returns its key, which is text (string), but the other buttons of this askChoice return a whole number (integer) and 'n' holds one type. If the dict has an entry and the player chooses its button, the Tease stops with an error at this line. To keep both, put the type of the variable 'n' before '=' in the declaration, as in ': integer | string', or give every button a value of one type.",
    ],
  ],
  [
    "TSV029 labelled dict",
    'let d = dict{"a": "A"}\nlet c = askChoice lose: d, "b"\nexit\n',
    [
      "E TSV029: A choice option with a value before its ':' cannot be a dict, as each button of a dict returns its key, but 'd' is a dict. Remove the value, or use the dict's 'values' to give every button that value.",
    ],
  ],
  [
    "TSV029 value of a dict's button",
    'let c = askChoice dict{"a": {text: "A", value: 1}}\nexit\n',
    [
      "E TSV029: Dict entry 'a': This button of a dict has two values, its key and one in its value property. Remove the value property to return the key. To return the object's value instead, put the button object in a list.",
    ],
  ],
  [
    "TSV029 property of a dict's button",
    'let c = askChoice dict{"a": {text: "A", hint: "x"}}\nexit\n',
    [
      "E TSV029: Dict entry 'a': A choice object can only have 'text' and 'background', but this one has 'hint'. Remove it.",
    ],
  ],
  [
    "TSV029 a dict's button that a later entry may replace",
    'let k: string = load("k", default: "b")\nlet c = askChoice dict{"a": {text: "A", hint: "x"}, [k]: {text: "B"}}\nexit\n',
    [
      "W TSV029: Dict entry 'a': A choice object can only have 'text' and 'background', but this one has 'hint'. Remove it. Unless a later entry has the same key and replaces this one, the Tease stops with an error at this line.",
    ],
  ],
  [
    "TSV029 option warning",
    'let c = askChoice hostValue otherwise (1..3), "b"\nexit\n',
    [
      "W TSV029: A choice option must be a choice value, a choice object { value?, text, background? }, a list, a set, or a dict, but 'hostValue otherwise (1..3)' may be a range here. If it is, the Tease stops with an error at this line. Copy 'hostValue otherwise (1..3)' into a list with the toList method first.",
    ],
  ],
  [
    "TSV029 computed option",
    'let o = 1..3\nlet c = askChoice o, "b"\nexit\n',
    [
      "E TSV029: A choice option must be a choice value, a choice object { value?, text, background? }, a list, a set, or a dict, but 'o' is a range. Copy 'o' into a list with the toList method first.",
    ],
  ],
  [
    "TSV029 element",
    "let c = askChoice [[1]]\n",
    [
      "E TSV029: A choice list element must be a choice value or a choice object { value?, text, background? }, but '[1]' is a list.",
    ],
  ],
  [
    "TSV029 element set",
    "let c = askChoice [set[1]]\nexit\n",
    [
      "E TSV029: A choice list element must be a choice value or a choice object { value?, text, background? }, but 'set[1]' is a set.",
    ],
  ],
  [
    "TSV029 element warning",
    "let c = askChoice [hostValue otherwise [1]]\nexit\n",
    [
      "W TSV029: A choice list element must be a choice value or a choice object { value?, text, background? }, but 'hostValue otherwise [1]' may be a list here. If it is, the Tease stops with an error at this line.",
    ],
  ],
  [
    "TSV043 contains",
    'say "abc".contains(1)\n',
    [
      "E TSV043: contains() needs text (string) or a regex for 'part', but '1' is a whole number (integer). Convert the value with the toString function.",
    ],
  ],
  [
    "TSV043 contains warning",
    'say "abc".contains(hostValue)\n',
    [
      "W TSV043: contains() needs text (string) or a regex for 'part', but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is text (string) or a regex first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
    ],
  ],
  [
    "TSV043 contains warning known",
    'let v = hostValue otherwise 1\nsay "abc".contains(v)\nexit\n',
    [
      "W TSV041: 'v' holds a whole number (integer), but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is a whole number (integer) first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
      "W TSV043: contains() needs text (string) or a regex for 'part', but 'v' may be a whole number (integer) here. If it is, the Tease stops with an error at this line. Convert the value with the toString function.",
    ],
  ],
  [
    "TSV043 matches",
    'say "abc".matches("a")\n',
    [
      "E TSV043: matches() needs a regex for 'pattern', but '\"a\"' is text (string). Write a regex such as '/[0-9]+/' instead, or make one from the text with the toRegex function.",
    ],
  ],
  [
    "TSV043 matches warning",
    'let v = hostValue otherwise "a"\nsay "abc".matches(v)\nexit\n',
    [
      "W TSV041: 'v' holds text (string), but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is text (string) first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
      "W TSV043: matches() needs a regex for 'pattern', but 'v' may be text (string) here. If it is, the Tease stops with an error at this line. Write a regex such as '/[0-9]+/' instead, or make one from the text with the toRegex function.",
    ],
  ],
  [
    "TSV043 substring",
    'say "abc".substring("bad")\n',
    [
      "E TSV043: substring() needs a whole number (integer) for 'start', but '\"bad\"' is text (string). Convert the text with the toInteger function.",
    ],
  ],
  [
    "TSV043 substring number",
    'let n = 1.5\nsay "abc".substring(n)\n',
    [
      "E TSV043: substring() needs a whole number (integer) for 'start', but 'n' is a number that can have decimals. Convert the number with the toInteger function, which drops the fraction.",
    ],
  ],
  [
    // (a place written `number` is no whole number whatever it holds, as at every whole-number use: #1173)
    "TSV043 repeat written number",
    'let n: number = 1\nsay "abc".repeat(n)\n',
    [
      "E TSV043: repeat() needs a whole number (integer) for 'count', but 'n' is a number that can have decimals. Convert the number with the toInteger function, which drops the fraction.",
    ],
  ],
  [
    "TSV043 repeat written optional null",
    'let n: number? = null\nsay "abc".repeat(n)\n',
    ["E TSV043: repeat() needs a whole number (integer) for 'count', but 'n' is null."],
  ],
  [
    "TSV043 substring warning unknown",
    'say "abc".substring(hostValue)\nexit\n',
    [
      "W TSV043: substring() needs a whole number (integer) for 'start', but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check 'hostValue' first, as in 'if hostValue is integer { say \"abc\".substring(hostValue) }'. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
    ],
  ],
  [
    "TSV043 dict key contains",
    "let d = dict{a: 1}\nsay d.contains(1)\n",
    [
      "E TSV043: A dict key is text (string), but '1' is a whole number (integer). Write a number key as text.",
    ],
  ],
  [
    "TSV043 dict key warning",
    "let d = dict{a: 1}\nsay d.contains(hostValue otherwise 1)\nexit\n",
    [
      "W TSV043: A dict key is text (string), but 'hostValue otherwise 1' may be a whole number (integer) here. If it is, the Tease stops with an error at this line. Write a number key as text.",
    ],
  ],
  [
    "TSV043 union",
    "let r = [1].union(3)\nsay r\n",
    ["E TSV043: union() needs a list or a set for 'other', but '3' is a whole number (integer)."],
  ],
  [
    "TSV043 union range",
    "let r = [1].union(1..3)\nsay r\n",
    [
      "E TSV043: union() needs a list or a set for 'other', but '1..3' is a range. Copy '1..3' into a list with the toList method first.",
    ],
  ],
  [
    "TSV043 union warning",
    "let r = [1].union(hostValue)\nexit\n",
    [
      // (the other list's elements join the receiver's whole numbers, checked where they meet them: r4-479)
      "W TSV041: 'r' holds whole numbers (integer[]) since line 1, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that every element of 'hostValue' is a whole number (integer) first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
      "W TSV043: union() needs a list or a set for 'other', but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
    ],
  ],
  [
    "TSV043 join separator",
    'say ["a"].join(1)\n',
    [
      "E TSV043: join() needs text (string) for 'separator', but '1' is a whole number (integer). Convert the value with the toString function.",
    ],
  ],
  [
    "TSV042 join elements",
    "let xs = [{n: 1}]\nsay xs.join()\n",
    [
      "E TSV042: join() can only join text, numbers, true or false, null, durations, angles, date and time values, script references, and regexes, but 'xs' holds objects. Select an element or a property first.",
    ],
  ],
  [
    "TSV042 join warning",
    "let xs = [hostValue]\nsay xs.join()\n",
    [
      "W TSV042: join() can only join text, numbers, true or false, null, durations, angles, date and time values, script references, and regexes, but 'xs' may hold values of another type here. If it does, the Tease stops with an error at this line.",
    ],
  ],
  [
    "TSV042 join warning known",
    "let xs = [hostValue otherwise {n: 1}]\nsay xs.join()\nexit\n",
    [
      "W TSV042: join() can only join text, numbers, true or false, null, durations, angles, date and time values, script references, and regexes, but 'xs' may hold objects here. If it does, the Tease stops with an error at this line. Select an element or a property first.",
    ],
  ],
  [
    "TSV043 sort elements",
    "let xs = [{n: 1}]\nxs.sort()\n",
    [
      "E TSV043: sort() sorts numbers, text, durations, angles, or date and time values, but 'xs' holds objects.",
    ],
  ],
  [
    "TSV043 sort warning",
    "let xs = [hostValue]\nxs.sort()\n",
    [
      "W TSV043: sort() sorts numbers, text, durations, angles, or date and time values, but 'xs' may hold values of another type here. If it does, the Tease stops with an error at this line.",
    ],
  ],
  [
    "TSV043 sort warning known",
    "let xs = [hostValue otherwise {n: 1}]\nxs.sort()\nexit\n",
    [
      "W TSV043: sort() sorts numbers, text, durations, angles, or date and time values, but 'xs' may hold objects here. If it does, the Tease stops with an error at this line.",
    ],
  ],
  [
    "TSV043 sort mixed typed",
    'let xs: (integer | string)[] = [1, "a"]\nxs.sort()\nexit\n',
    [
      "W TSV043: sort() sorts elements of one type, but 'xs' may hold both numbers and text here. If it does, the Tease stops with an error at this line.",
    ],
  ],
  [
    "TSV043 sort mixed three types",
    'let ys:(integer|string|duration)[]=[2,"a",1 s]\nys.sort()\nexit\n',
    [
      "W TSV043: sort() sorts elements of one type, but 'ys' may hold numbers, text, and durations here. If it does, the Tease stops with an error at this line.",
    ],
  ],
  [
    "TSV043 toJson nested",
    "say toJson({a: [1..2]})\n",
    [
      "E TSV043: toJson(...) cannot write this object: it holds a range, which has no JSON form. Write plain values, such as text, numbers, lists, or dicts, instead.",
    ],
  ],
  [
    "TSV043 toJson direct",
    "say toJson(1..2)\n",
    [
      "E TSV043: toJson(...) cannot write a range, which has no JSON form. Write plain values, such as text, numbers, lists, or dicts, instead.",
    ],
  ],
  [
    "TSV043 toJson warning direct",
    "let x = hostValue otherwise /a/\nsay toJson(x)\n",
    [
      "W TSV041: 'x' holds a regex, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is a regex first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
      "W TSV043: 'x' may be a regex here, which toJson(...) cannot write. If it is, the Tease stops with an error at this line. Write plain values, such as text, numbers, lists, or dicts, instead.",
    ],
  ],
  [
    "TSV043 toJson warning nested",
    "let x = [hostValue otherwise /a/]\nsay toJson(x)\n",
    [
      "W TSV043: 'x' may hold a regex here, which toJson(...) cannot write. If it does, the Tease stops with an error at this line. Write plain values, such as text, numbers, lists, or dicts, instead.",
    ],
  ],
  [
    "TSV043 toJson warning nested obj",
    "let o = {a: hostValue otherwise /x/}\nsay toJson(o)\nexit\n",
    [
      "W TSV043: 'o' may hold a regex here, which toJson(...) cannot write. If it does, the Tease stops with an error at this line. Write plain values, such as text, numbers, lists, or dicts, instead.",
    ],
  ],
  [
    "TSV012 pair iterable",
    "for k, e in [1] { say e }\n",
    [
      "E TSV012: A 'for' loop with a key and a value goes through a dict, but '[1]' is a list. To go through a list with its positions, write a range, as in 'for i in 0..names.length', and read each element as 'names[i]'. Keep the list unchanged during the loop.",
    ],
  ],
  [
    "TSV012 warning",
    "for e in hostValue { say e }\nexit\n",
    [
      "W TSV012: A 'for' loop goes through a list, set, dict, or range, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
    ],
  ],
  [
    "TSV012 warning known",
    "for e in hostValue otherwise 1 { say e }\nexit\n",
    [
      "W TSV012: A 'for' loop goes through a list, set, dict, or range, but 'hostValue otherwise 1' may be a whole number (integer) here. If it is, the Tease stops with an error at this line.",
    ],
  ],
  [
    "TSV043 calendar date",
    'let d = toDate("2026-08-11")\nlet e = d + (1 calendar day + 2 h)\nsay e\nexit\n',
    [
      "E TSV043: A date moves only by calendar units, not by 1 calendar day 2 hours. A date has no clock time, so leave out the 2 hours.",
    ],
  ],
  [
    "TSV043 calendar date compound",
    'let d = toDate("2026-08-11")\nd += 1 calendar day + 2 h\nexit\n',
    [
      "E TSV043: A date moves only by calendar units, not by 1 calendar day 2 hours. A date has no clock time, so leave out the 2 hours.",
    ],
  ],
  [
    "G2 compound o.x",
    "let o = {x: hostValue otherwise null}\no.x += 1\nexit\n",
    [
      "W TSV043: '+' needs a number, but 'o.x' may be null here. If it is, the Tease stops with an error at this line. Check that it is not null first.",
      "W TSV043: '+' needs a number, but 'o.x' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that it is a number first. The value comes from outside the script, so its type is known only when the script runs.",
    ],
  ],
  [
    "G2 compound null var",
    "let x = hostValue otherwise null\nx += 1\nexit\n",
    [
      "W TSV041: 'x' holds a number or null, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is a number first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
      "W TSV043: '+' needs a number, but 'x' may be null here. If it is, the Tease stops with an error at this line. Check that 'x' is not null first.",
      "W TSV043: '+' needs a number, but 'x' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'x' is a number first. 'x' comes from outside the script, so its type is known only when the script runs.",
    ],
  ],
];

/**
 * S9b's sentences word for word (#1437): every new or changed sentence
 * of the checks that owe the runtime nothing, TSV029, C13's consumers and G2, as the compiler reads them (`checkedResult`:
 * the analysis's diagnostics with the static ones, a known calendar offset one diagnostic), each source's diagnostics
 * in order.
 */
test("S9b's sentences read word for word, each source's diagnostics in order (#1437)", () => {
  const differing: string[] = [];
  for (const [name, source, expected] of cases) {
    const request = coreRequest(main(source));
    assert.ok(request !== null, name);
    const { diagnostics } = checkedResult(analyseCore(request), request);
    const text = messageSource([source], diagnostics);
    const got = diagnostics.map(
      (diagnostic) =>
        `${diagnostic.class === "compile-error" ? "E" : "W"} ${diagnostic.code}: ${coreMessage(diagnostic, text)}`,
    );
    if (JSON.stringify(got) !== JSON.stringify(expected))
      differing.push(`${name}:\n  ${got.join("\n  ")}`);
  }
  assert.deepEqual(differing, []);
});

test("the result the evidence tools count from gives each error the compile gives, at its place (#7988)", () => {
  const rows: readonly (readonly [source: string, error: string, at: string])[] = [
    ["let a = askChoice []", "TSV029", "askChoice []"],
    ["say 1 / 0", "TSV050", "1 / 0"],
    ["say sqrt(-4)", "TSV043", "-4"],
    ['if chance(150) { say "x" }', "TSV043", "150"],
    ["say pow(-8, 0.5)", "TSV043", "pow(-8, 0.5)"],
    // (the analysis's own error at the argument gives way to the argument's: one error)
    ["say round(2.5, decimals: 1.5)", "TSV043", "1.5"],
    ['let t = timer async 5 s { say "x" }\nlet a = load("k", default: t)', "TSV043", "t"],
    ["global g: integer = [1, 2].random()", "TSV055", "[1, 2].random()"],
  ];
  for (const [line, code, at] of rows) {
    const source = `${line}\nexit\n`;
    const start = line.lastIndexOf(at);
    const expected = [`${code}@${start}-${start + at.length}`];
    const files = main(source);
    const compiled = compileProject(files).diagnostics.flatMap(({ severity, code, span }) =>
      severity === "error" ? [`${code}@${span.start.offset}-${span.end.offset}`] : [],
    );
    assert.deepEqual(compiled, expected, `the compile: ${line}`);
    const request = coreRequest(files);
    assert.ok(request !== null, line);
    const checked = checkedResult(analyseCore(request), request).diagnostics.flatMap((d) =>
      d.class === "compile-error" ? [`${d.code}@${d.site.start}-${d.site.end}`] : [],
    );
    assert.deepEqual(checked, expected, `the evidence tools' result: ${line}`);
  }
});

test("the evidence tools' result holds each error beside a load whose default nests 256 deep (#8530)", () => {
  const deep = `${"{branch: ".repeat(256)}7${"}".repeat(256)}`;
  const source = [
    'let t = timer async 5 s { say "x" }',
    'let a = load("a", default: t)',
    `let b = load("b", default: ${deep})`,
    'let c = load("c", default: t)',
    "say sqrt(-4)",
    "exit\n",
  ].join("\n");
  const request = coreRequest(main(source));
  assert.ok(request !== null);
  const checked = checkedResult(analyseCore(request), request).diagnostics.map(
    ({ class: kind, code, site }) => `${kind} ${code} ${source.slice(site.start, site.end)}`,
  );
  assert.deepEqual(checked, [
    "compile-error TSV043 t",
    "compile-error TSV043 t",
    "compile-error TSV043 -4",
  ]);
});
