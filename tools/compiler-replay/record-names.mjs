// The names of the fields of the compiler's own records, for `apart-packages-compile.mjs`: outside the objects that it
// lists, no other name is shown of a package's plan, facts, checked result, diagnostics or errors, since a record can be
// keyed by a text of the script's, or by one that the script works out. A field that a later change adds is hidden until
// it is added here. They are the `readonly` fields declared on 2026-12-30 in `src/plan/model.ts`, `src/diagnostics.ts`,
// `src/source.ts`, `src/way-facts.ts`, `src/type-inference/backend.ts` and, of `src/type-inference/core/`, `result.ts` and
// `items.ts`.
export const RECORD_NAMES = new Set(
  `
  above accepted accessibleName action addChecks against allowCamera allowFile allowSkip answer
  answers arguments assignment async at background backgroundTemporary beside besides binding
  bindings binds block bodyEntryInstruction bodySpan booleanPrefill boundary brought builtins
  buttonLabel buttonLabelTemporary buttonText buttonTextTemporary calendar call callable called
  callee cancel cannotRun capture captures capturesTaggedPhotos catalog cellCheck cellChecks cert
  checked checks chosenChecks class code collection column command condition constantWrite
  constantWrites context contextualSpeakerTemporary continueTarget conversion copied coreChecks
  count cues days decider declarationSpan declared declaredList default defaultOf defaultSpan
  defaultTemporary destination destinationTemporary detail diagnostics differences direct display
  divides domain domainOnly duration earlier ec edge el element elements eligible empty end endAt
  endInstruction entries entryInstruction eo epochMilliseconds expectBoolean expected
  expectedResult expects expression extOnly facts fallback fallbackCheck fallbackChecks fallbacks
  families fan field fields file fileName fileNameTemporary files finishFunctionId first fits
  flags flow fn formShapes format forms from fromExternal functionId functions gate global globals
  guarded handle handleStore handler handlerFunctionId hasDefault higherLevel hint hintTemporary
  holder holds id image imageCatalog images implicitReturnInstruction inclusive index indexCheck
  indexChecks ingress instruction instructions integer interactionKind into item joined keepExtra
  keeps key kind kinds known label labels lacking later leavesOutUnknown left lets levels limit
  line list loaded loads loopId loopKind loose max media member members message messageTemporary
  method milliseconds mime min missing missingTests mode months more name negated nested none
  nothing nullFrom numericKind numericKinds object obligation offset on onFile onTimeout open
  openPart operand operands operator option optional options optionsTemporary outcome outside
  owner pacing pair parameter parameterIndex parameterName parameters part partChecks parts
  password passwordField path paths pattern persist pick picks place placeType placement prefill
  prefillTemporary preparedUi preselected presence present presentation problem program properties
  property proved provenance publicKey question read reads reason reasons receiver receiving
  refused related repair repairs repeat requestTemporary requireExisting requiredCheck requirement
  result returnInstruction right root rootEndInstruction rule runCheck runtimeChecks saved sc
  scriptCatalog select selfHandle severity shape sharedWrites shown site skipPolicy sl so source
  sourceSpan span speaker speakerFlow speakerTemporary speakers spelling start startAt
  startInstruction steps storage storageTypes store subject submit submits suggest suggestion tag
  tags takes takesNull target temporalKind temporaryCount temporaryId temporaryIds tested tests
  text textTemporary timeLock timeout timeoutTemporary title titleTemporary type
  typeAnalysisWorkLimit typeCheck types ui uncheckedProperties union unit unreachable
  untypedParameter use value valueVariable values variable version volume warned ways widened
  widenedFile within word work writer writerFile writers written
  `
    .trim()
    .split(/\s+/u),
);
