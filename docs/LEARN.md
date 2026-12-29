# Learn mode

Learn is Vector's second space, next to Work. Switch between them at the top of the sidebar. A lesson belongs to a subject, not to a project, and works with any model that Vector can reach, including from a paired phone.

## A lesson

1. **Measure.** The tutor asks up to 8 questions to find where the learner's understanding ends.
2. **Plan.** It lists the ideas between there and the goal as a map. The learner can ask for changes before starting.
3. **Teach.** For each idea the learner predicts, reads an explanation and answers a check. If the check doesn't land, the tutor explains it another way and checks again. Any idea can be skipped.
4. **Done.** The tutor ties the ideas back to the goal.

"Ask the tutor" answers a side question at any point without moving the lesson on.

## Drawings

The tutor can put a graph or a sketch in an explanation, a question or a summary. Pointing at a graph shows the value of each curve there. Drawings are kept out of options, hints and answer keys.

In an explanation it can also give the learner a demo: a sketch or graph with up to three sliders, and a play button when time is part of it.

## Lessons from a PDF

"Learn from a PDF" on the start view takes a chapter from the PDF's bookmarks or any range of up to 60 pages. The plan notes which pages each idea comes from, and explanations name the page they rest on. Only text is read: figures are not seen, and a scan has no text to read.

## Looking things up on the web

With "Look it up on the web" checked, the lesson's goal is searched for while the learner answers the opening questions. The plan waits for the result, and the learner can go on without it. The lesson then lists its sources, and small numbers in an explanation point to them. It works with Claude and Codex models, for a goal without a PDF or a text from Work. A search that fails never stops the lesson.

## Practice

A practice session poses 1 to 8 problems that need ideas from earlier lessons without naming them. The learner can take up to three hints, each a little larger. Each answer updates how strong the idea is (new, shaky or solid) and when it is next worth practising: solid ideas come back after 2, 5, 12, 30, then 60 days, shaky ones within a day.

## Flashcards

The tutor writes one to three cards for each learned idea when the learner asks, from a finished lesson or the Flashcards view. The learner can edit, delete and add cards. A review shows the question, then the answer, and the learner says how well they remembered it: Again, Hard, Good or Easy. Each button shows when the card comes back. Reviewing needs no model, so it works offline.

## The knowledge map

Every idea that lands becomes a concept on the map, linked to the ideas it rests on. Concepts outlive their lesson. The tutor sees them when it plans a new lesson, so it can build on them instead of teaching them again. The learner can take a concept off the map.

## Teach me this

Every agent reply in Work has a "Teach me this" button. It opens Learn with the reply attached as material for a new lesson. Nothing is sent to a model until the learner starts the lesson.

## How it is built

| File                                               | What it does                                                                     |
| -------------------------------------------------- | -------------------------------------------------------------------------------- |
| `src/learn/types.ts`                               | The contract between the window and the main process: requests, events and data. |
| `src/learn/service.ts`                             | `Learn`: storage, validation and the step machine.                               |
| `src/learn/tutor.ts`                               | Prompts, the reply format and its parser.                                        |
| `src/learn/drawing.ts`                             | Reads and checks graphs and sketches. `LearnDrawing.tsx` draws them.             |
| `src/learn/pdf.ts`                                 | Reads a PDF's text and bookmarks in the window. `LearnPdf.tsx` picks its pages.  |
| `src/learn/pages.ts`                               | Chooses the pages a step needs and writes them into the prompt.                  |
| `src/learn/demos.ts`                               | Reads and checks demos. `LearnDemo.tsx` runs them.                               |
| `src/learn/research.ts`                            | The web search's prompt, its notes and citations. `LearnSources.tsx` shows them. |
| `src/learn/practice.ts`                            | Practice prompts, reply checks and outcomes.                                     |
| `src/learn/cards.ts`                               | When a flashcard comes back. `LearnCards.tsx` is the view.                       |
| `src/learn/concepts.ts`                            | Strength, due dates and the links between concepts.                              |
| `src/learn/teach.ts`                               | Hands text from Work to a new lesson.                                            |
| `src/learn/demo.ts`                                | The offline sample lesson, used by the Demo model.                               |
| `src/learn/LearnUI.tsx` and the other `.tsx` files | The sidebar and screens. `state.tsx` fetches, `layout.ts` places the map.        |

Decisions worth knowing before changing it:

- **The service picks each step, not the model.** The tutor only fills in the step it is given, so it can't skip a check or end early.
- **The tutor has no tools.** It gets text and returns text. It can't read files, run commands or browse.
- **A web search is a separate call** that gets the goal and nothing else about the learner, with the provider's own search as its only tool. Claude may also open the pages it found. Vector answers each of those requests and refuses any other address, so a page can't send the model elsewhere. A source that wasn't in the results is dropped. Codex may not report them, so its sources can't be checked that way.
- **Answer keys stay in the main process** until the question is answered. `publicLesson` removes them, and the live stream carries only the tutor's prose.
- **Replies are tagged text, not JSON.** Backslashes in formulas break JSON. A reply that can't be used gets one automatic correction request, then the lesson offers Try again.
- **Input is saved before the tutor runs.** After a stop, a failure or a restart, Try again repeats the step that was owed.
- **A model's markup never reaches the page.** A sketch is read into known shapes, plain numbers and Vector's own colors, and a graph's formula is parsed, never run as code. A bad drawing gets one correction, then the reply is kept without it.
- **The window reads the PDF**, with pdf.js, and sends only the text of the chosen pages. The file is not stored. The text has its own table and goes with its lesson.
- **Planning sees every chosen page, teaching only the pages an idea is about.** Pages too long for the prompt keep their start. Without page numbers from the plan, the pages that share the most telling words are used (`pages.ts`).
- **Flashcards don't change how strong an idea is.** Remembering a sentence isn't using an idea, so only practice counts. Taking an idea off the map deletes its cards; deleting a lesson keeps them.
- **A demo is formulas, not a program.** Each slider position fills in plain numbers, and the result goes through the same readers as any other drawing. Before the learner sees it, it is tried at the start and both ends of every slider.
- **Math is rendered as MathML**, so no KaTeX fonts or styles are shipped.
- **Work stays mounted while Learn is open**, so drafts, panels and running agents are untouched.

The four-phase method was inspired by LearnHarness, which is AGPL. No code or prompts were taken from it, and none may be copied in.
