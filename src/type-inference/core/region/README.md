# Analysis input

What the core's passes read of the program they analyse (#2768): `input.ts` declares `AnalysisInput`, the places,
constraints, flow graph, dominators and indexes a pass reads, and the capabilities it uses that take no coordinate (its
ledger, item scope, refusal path, nesting, spender and the request's names).

`CoreProgram` (`../program.ts`) is the input of the whole program; `createPass` (`../answers.ts`) gives it to each pass
as `CorePass.program`. The root's own modules (`../program.ts`, `../answers.ts`, `../backend.ts`, `../slice-answers.ts`,
`../result.ts`, `../check-result/`, `../function-requirements/`, `../retained/`) read `CoreProgram` itself.

## Per-call answers

On the candidate route a function whose declaration holds a refusal of `untypedFunctionPlace` or `transferDerived`
can be answered per call (#2768): the base analysis goes on past those refusals, and each distinct tuple of kinds
its calls prove is analysed as a request of the declaration and the callees it copies. Such a refusal outside every
function, where a root statement receives a call's result, is answered by one request of that statement. Where every
request agrees, its checks are published at the root and the refusals are lifted; otherwise the route publishes the
base's answer over all calls where each refusal's own rule admits it (`OverAllCalls`), else that refusal stands.

### The screen

`eligible.ts` admits a function, and each callee the request copies, only when its flow region is in no cycle of calls
and no block's reach; each constraint of its region or of a block it sets is a `has` of a scalar atom, a `read`,
`return`, `exit`, `knownValue` or anchored `test`, a store of a local's one initializer or of a default, a `call` of a
copied function, or an operation of the families `operator`, `comparison`, `logic`, `unary`, `typeTest`, `interpolation`
or `say`, all on its own places; a `has` of another type but a speaker (which a request does not declare again), and an
operation of another family, only where none of its places can depend on the call (`dependence.ts`: joined to a formal
through the region's constraints, in either direction: a test of the values, not of whether it runs in a call;
publication compares checks across requests and against corresponding base checks); each written formal is `integer`,
`number`, `string` or `boolean` without a default; at most one default, of an unwritten formal, is a literal or a read
of an earlier formal; and its source calls (`source-calls.ts`, live, dead and after `exit`) stand outside another
function's default, a loop's head and a block, one of them live; a callee in its own stub's request (below), which
answers one call, is not checked for its source calls. A root statement (`receiving.ts`) passes on the same table,
without the exception for what cannot depend on the call (#2768), over its own places, the copied and stubbed functions'
parameters and results, and the root `let`s of a written scalar type it reads, assigns or `+=`s; none of its constraints
is in a block, and its calls stand outside a default, a loop's head and a block.

### Facts and widening

A call's vector (`binder.ts`) holds, for each unwritten formal the body or a default reads, the fact its actual proves
or `omitted`, by the call's binding, made once a call: each supplied actual by the formal it binds, a supplied `null`
apart from an omission. A number, boolean or `null` literal or a text without interpolation, parentheses unwrapped,
proves its own fact (`producers.ts`); another proves its source type, with a value of that kind, where its answer at
its own occurrence agrees (`provedKind`, each node by its answer in the view, so an identity call is its argument; a
bare read's integer answer within a number type too), each read inside it answering its own source type, each answer
one scalar kind, definite, with no reason, outside data or failed test. The source type (`source-type.ts`, ruling 52099) reads no answer's items, so a type test's narrowing gives none (#4784); its two switches,
`expression` and `binding`, decide each form, and `SOURCE_TYPE_RULES` admits the operator rows: a literal; an
interpolation whose parts each have one; a group; a sign, arithmetic or an ordered comparison by the runtime's operator
rows the table admits (the sign a unary `-`; a unary `+` has no row); a binding or formal of a
written scalar type, that kind; an unwritten one, its initializer, stores, arguments and default each proved and
agreeing (an integer beside a number widens it), where it has a contract only its one kind, which may refuse the proof
and never supplies one. Any other producer (a call, an index, a property, a loop variable, a cycle) proves nothing, and
an actual proved nothing of may keep the base's refusal. An actual whose own answer there has no value is unreached;
one whose inner read alone has none proves nothing (#4777). The answers are the base's at a root call; inside a function, for a
callee of several source calls, the request's of each application of the function's prover (the function, or the
prover of the function holding its one source call), which copies it with its shared callees held by the host's value
(`probeOf`); an application whose request no value of the actual reaches makes no vector, and a stub there holds the
host's value. An arm that a test of another variable rules out in an application is still answered there, so it adds
that application's vector (#4777). A callee's one call inside a function is answered in its caller's request
instead. No rule of the core reads a formal's value, so the value a fact carries changes no answer. A formal one of whose contributors, a slot of a
source call's vectors, is a number takes every integer fact as a number (`widening.ts`, V30 §12); a call that never
runs contributes by its literals, and one with another actual keeps the base's answer (ruling 50673, #4491). Where a
live call's actual of a formal in its vector is no literal, a call that never runs whose vector none of the function's
applications holds keeps the base's refusal by name, since no request checks it (#4395, ruling 52417). With a
default, each vector that supplies the defaulted formal adds an obligation that omits it. No request is made where a
vector or obligation omits a widened formal.

### The request

`request.ts` copies the declaration's parsed subtree by an explicit stack, every position moved back by its start, then
each copied callee's, each one position past the text before it, and adds a call of the declaration with each fact as a
literal node, by name, then `exit`; a written formal, and an unread formal without a default, is passed a host value's
read, so it is typed by its declaration alone. A stubbed callee is a compact signature past `exit`: its name, its formals
with their written types and defaults, under its proved result kind, with a body that returns a value of that kind, or,
in a proof's request and for a call whose actual has no value of its own there, with no written result and a body that
returns the host's value; it holds none of the callee's body, text or spans, and a formal its call does not name takes
a name of the host's. A root
statement's request (`receivingRequest`) declares each outer `let` it reads or stores again, with its written type and
a host value, then copies the statement and its callees, then `exit`. The request's text is that of the copied
declarations, each part's length debited to the compile before it is copied, and one unit per generated position
before the node at it is made. Its options are the host globals that an identifier
of its copied parts spells, the host value's one name (neither it nor a `<host>_<i>` formal is an identifier of the
source's syntax), the built-ins and the compile's limit, with what the name check finds in its own file (`../backend.ts`,
`regionalOptions`); a global is never taken as unwritten, since a write anywhere in the program can reach it. The route
analyses it as any request, its own ledger debiting each unit to the compile's: a stop there is the compile's own.

### The driver

`specialize.ts` tries each function holding a liftable refusal on its own; where that keeps the base's refusal and the
function has one source call, it tries what holds that call, and so on up, each once: a function, or at the top level
a root statement, where the climb ends. A liftable refusal no function holds is answered at a root statement too
(`receiving.ts`): the outermost one of a receiving kind (a `let`, an assignment, an `if`, a `say` or an expression
statement) holding it, through statements of other kinds (a loop's body), so that one request answers every receiver
inside it; an inner receiver whose outer one fails the screen keeps the base's refusal (#2768). The climb also ends at a
function whose own vectors passed: its callers would copy its closure again with the same facts. Ownership is decided
once, in the first pass, before any request is built: a function that an owner's passing screen publishes, a
function's or a root statement's, belongs to the first owner that claims it. In the two later passes a climb from it
goes to that owner, and on to the owner's own owner where a later one claimed it, so only the last builds a request
and no two requests copy one published part, in any declaration order. The holders are tried callers first (by the
depth of their one-call chain), so an owner claims its chain before its members are tried; a first owner that a root
statement claims later is one at the same depth tried earlier, and its members' climb passes it in each later pass, a
cost that depends on the declaration order (#4689).

The driver runs three passes. The first takes every owner's closure and screen and builds no
request, gathering each shared callee's demanded vectors, those of its calls in a part a request would copy, in each of
the owner's requests; the second settles every owner by its closure, the predicate below and its screen, and where one
fails, the compile keeps the base's refusal with no request built; the third proves the stubs and builds the requests.
A proof's request (above) runs once, in the pass that first asks for it. The two later passes skip a function the first
gave to another owner. A try
takes the function's vectors and obligations from all its source calls, then its closure (`closureOf`), each callee once
in it: a callee whose one source call stands in a published part, the function or statement answered or another such
callee, is copied and published; a callee with several source calls is held, in each of the owner's requests, by a stub
of its vector there where its calls widen no formal and leave no call that never runs unchecked (above), its demanded
vectors are no more than its source calls (I ≤ C, which literal actuals alone never pass) and are told apart by one
formal, and its own
request for that vector gives one scalar result kind with no error or refusal, proved once per vector; that request
holds no stub, so a callee whose own closure calls a shared one keeps no stub. Vectors are told apart by one formal
where one formal's kind, or its omission, differs between every
two of them: one vector is; `(integer, integer)` and `(string, string)` are, by either formal; `(integer, integer)`,
`(integer, string)` and `(string, integer)` are not, and keep the base's refusal by name (#2768). Else the base's
refusal stands: no request copies a callee it does not publish (ruling 47384). No two of them share a name: a function is called
only from its own file, a global function calls only global ones (ADR 0022 §3 rules 2 and 5), and a global function's
name is its own in the project. All are screened. A function runs one request per distinct tuple of kinds among the
vectors and obligations, within I ≤ C and I + O ≤ C + D for its I vectors, O obligations, C source calls and D defaults;
a root statement runs one. A function past these caps, with an actual that proves no fact, a callee called more than
once in its request, a call of the root's flow that the inventory (`source-calls.ts`, which takes the flow walk's
operands) does not hold, or whose request ends (a refusal its listing cannot pass or a non-work limit) keeps the base's
refusal.

### Publication

`../check-result/invocation-checks.ts` merges each answer's outputs over the parts it publishes (the function or root
statement answered, then its published callees): an entry of the runtime checks or the six fields of `CoreRuntimeChecks`
that every output gives, by node kind, span and payload, is published at the root's node of that kind and span in the
part it stands in, beside every base check; an entry some outputs give and others do not, or another payload than the
base's or another answer's at that node, is a difference. A diagnostic, known by its code, severity and span, or a
refusal, known by its span, inside a published part in some outputs only is a difference; in all of them, or a refusal
or an error past the published parts, the base's stands; a warning past them, in a stub, an outer `let` or at the
generated call, is not the answer's to give. With none, the base's diagnostics inside each published part are dropped
where a lifted refusal refused each of them, else the base's stands. The other fields of the result are the base's. Each
answer is judged on its own, then against the others. The publisher returns no publication where an answer differs or
the base's stands (`publishInvocations`' `differs` and `base`); the route then publishes the base's answer over all
calls where each refusal's rule admits it (`../backend.ts`'s `overAllCalls`), else that refusal is the compile's, so
which refusal a compile gives does not depend on the order of the answers or of the declarations.

A default no call takes is not checked against its function's body (#4556). A function copied into its owner's request
takes the owner's call of it rather than its own applications: its default is checked where that call omits the
argument.

### Charging

The region's modules and the adapter's six functions in `../backend.ts` (`regionalOutput`, `proofsOf`, `occurrence`,
`answerAt`, `sourceGraph`, `regionalOptions`) charge what they walk themselves through `../charged-iteration.ts`, each
body on entry; a request's text is debited before it is copied or read. Two modules are off the charging lint's list:
`debit.ts`, itself the charge of each regional unit to the compile's ledger, and `syntax-walks.ts`, whose walks by a
node's fields are debited by their callers' text or charge each record and list member by `visit`. Every call that
leaves the others has a row in the lint (`tools/oxlint/type-core/check-charged-iteration.mjs`, `REGION_BOUNDARIES`),
whose header names what the rule checks and leaves unseen. What a call leaves uncharged is a residual row under its
issue: the eager syntax-child helpers (#4877), the synthetic program's semantic validation (#4883), the analysis's
setup before its charge (#4884) and the shared value paths' preparation (#4885).
