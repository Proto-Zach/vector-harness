# Learn mode

Learn is Vector's second space, next to Work. Switch between them at the top of the sidebar. A lesson belongs to a subject, not to a project, and works with any model that Vector can reach, including from a paired phone.

## A lesson

1. **Measure.** The tutor asks up to 8 questions to find where the learner's understanding ends.
2. **Plan.** It lists the ideas between there and the goal as a map. The learner can ask for changes before starting.
3. **Teach.** For each idea the learner predicts, reads an explanation and answers a check. If the check doesn't land, the tutor explains it another way and checks again. Any idea can be skipped.
4. **Done.** The tutor ties the ideas back to the goal.

"Ask the tutor" answers a side question at any point without moving the lesson on.

## How it is built

| File | What it does |
| --- | --- |
| `src/learn/types.ts` | The contract between the window and the main process: requests, events and data. |
| `src/learn/service.ts` | `Learn`: storage, validation and the step machine. |
| `src/learn/tutor.ts` | Prompts, the reply format and its parser. |
| `src/learn/demo.ts` | The offline sample lesson, used by the Demo model. |
| `src/learn/LearnUI.tsx` and the other `.tsx` files | The sidebar and screens. `state.tsx` fetches, `layout.ts` places the map. |

Decisions worth knowing before changing it:

- **The service picks each step, not the model.** The tutor only fills in the step it is given, so it can't skip a check or end early.
- **The tutor has no tools.** It gets text and returns text. It can't read files, run commands or browse.
- **Answer keys stay in the main process** until the question is answered. `publicLesson` removes them, and the live stream carries only the tutor's prose.
- **Replies are tagged text, not JSON.** Backslashes in formulas break JSON. A reply that can't be used gets one automatic correction request, then the lesson offers Try again.
- **Input is saved before the tutor runs.** After a stop, a failure or a restart, Try again repeats the step that was owed.
- **Math is rendered as MathML**, so no KaTeX fonts or styles are shipped.
- **Work stays mounted while Learn is open**, so drafts, panels and running agents are untouched.

The four-phase method was inspired by LearnHarness, which is AGPL. No code or prompts were taken from it, and none may be copied in.
