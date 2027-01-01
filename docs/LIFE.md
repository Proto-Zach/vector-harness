# Life mode

Life is Vector's third space, next to Work and Learn. It shows the Today of a private self-care site: suggestions to answer, the plan, weekly goals and what was recorded automatically. The site holds the data. Vector keeps a copy so the view opens at once and works offline, and does background planning jobs for the site.

## Data flow

The site can't reach this PC, so Vector always calls: `POST <site>/api/life/<op>` with JSON and the device key. `src/life/contract.ts` is Vector's copy of the site's contract.

| File                                             | What it does                                                                                                                                                                             |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/life/types.ts`                              | The contract between the window and the main process.                                                                                                                                    |
| `src/life/service.ts`                            | `Life`: the connection, the saved Today, unsent changes and the job runner.                                                                                                              |
| `src/life/jobs.ts`                               | The job handlers, by kind.                                                                                                                                                               |
| `src/life/diet.ts`                               | The `diet.menu` job: writes the week's dinners. The site checks them.                                                                                                                    |
| `src/life/recipes.ts`                            | `diet.inbox` turns shared text into recipes, `diet.foods` finds foods in USDA's table, `diet.estimate` estimates servings and writes lunches that keep. The site keeps the numbers.      |
| `src/life/photos.ts`                             | `diet.photos` lists the food in photos of the kitchen, for Zach to check on the site. What is not theirs was painted over on the phone.                                                  |
| `src/life/social.ts`                             | `social.rank`: orders the week's events. The site makes the suggestion itself and copes without this.                                                                                    |
| `src/life/notepad.ts`                            | What the agents' read-only `notepad` tool answers: the to-dos, calendar and notes from the site (`/api/notes/view`). It is offered while the site is connected and asks for no approval. |
| `src/life/watch.ts`                              | `watch.ask`: answers a question spoken to the watch, in a sentence or three. The site makes the changes it asks for.                                                                     |
| `src/life/LifeUI.tsx` and the other `.tsx` files | The sidebar and screens. `state.tsx` fetches, `time.ts` handles the site's time zone.                                                                                                    |

- **Connecting.** Vector makes its own key and asks the site at `/api/life/pair` every few seconds for up to ten minutes. The owner compares a code and taps Allow there. A restart in between goes on with the same request. A key from the site can also be pasted.
- **The key** is stored encrypted with Electron's `safeStorage`. It never goes back to a window and is only sent to the address it was saved with, which must be https (or this PC). Redirects are errors. A paired browser can use Life but not connect or disconnect it.
- **Today** is refreshed when Life opens, when the window gets focus and every minute while it is visible.
- **A status of `unknown` reads "No record".** Never show it as missed or failed.

## The site's pages in the desktop window

Once connected, the desktop app has the phone's menu under every space, and Today, the notepad, Workouts, Food and Social are the site's own pages. They read and write the same data as the phone, so nothing is copied or synced here.

- `src/site-view.ts` owns the page: a `WebContentsView` with a browser profile of its own (`persist:vector-site`). `src/life/SitePages.tsx` keeps it in place and hides it under dialogs. Agents can't reach it.
- The owner signs in there once, with the emailed code. Vector's device key is not used for it. Disconnecting the site also signs out.
- **Where links go** is decided in `src/site-link.ts`: the site stays, `/work` and `/learn` switch to Vector's own spaces, everything else opens in the person's browser. Only a redirect by the site itself (connecting Kroger) may leave it inside the window.
- **The theme is this PC's.** It is picked on the Themes page in this window and kept in its profile, never on the server. `keepLook` copies the finished colors so Work, Learn and the title bar use them. The phone keeps its own. The font in Work and Learn is the Aa button's; the site's pages use the site's font.
- Without a connection, Vector's saved Today stands in. A paired browser on the private address also gets that one.

## Work and Learn on the site

With this on (Life > Setup), the owner's site opens Work and Learn from this PC, and the phone needs no Tailscale. `src/door.ts` runs it:

1. It reads this PC's `ts.net` name and reports `https://<name>:8443` to the site (`/api/vector/pc`), which answers with a key.
2. It opens a second listener on 127.0.0.1 (`Web.openDoor`) and runs `tailscale funnel` to it. The first time, Tailscale shows a link to approve Funnel.
3. The owner allows the address in Setup on the site.

- **The Funnel address is public.** The listener refuses every request without the site's key before it looks at anything else, and then asks for a pairing or passkey like the private address does. Neither lock replaces the other.
- The site names the address the browser sees in `X-Vector-Origin`. It is believed because the key is right. Pairings and passkeys belong to that address.
- On the site, everything sits under `/pc` (`src/site.ts`). Life there is the site's own Today.
- The site's menu is drawn under Work and Learn (`src/SiteBar.tsx`), since an installed web app has no back button. It replaces the space switch there. Its areas and order are the site's (`app/life/nav.tsx`), so change both.
- The look chosen on the site applies too (`src/look.ts`): the site keeps finished colors in the browser. Write `var(--t-line, #393939)` in a stylesheet when no token fits: the app shows the second value, the site's look the first.
- The font (`src/font.ts`) covers everything but code. In the app it is picked with the Aa button at the bottom of the sidebar and kept there; on the site it comes with the look. `fonts` has the same list as the site's `lib/look/look.ts`, so change both.
- `X-Vector-Scope: widget` marks an iPhone widget. It and its pairing can only use `inbox`, `approve` (allow or deny, never a standing permission) and `send`.
- It is off by default, comes back after a restart, and ends with Vector. The private address on port 443 is separate and keeps working.

## Restart rules

Everything is written to SQLite (`life_*` tables) before Vector acts on it, so the app can stop at any moment.

- **Changes** go into `life_outbox`, show at once, and are sent in order. They leave the outbox when the site has answered. A change may be sent twice after a crash, which the site's operations allow.
- **Failures.** Offline and temporary errors are retried after 15 seconds, then less often, up to every 5 minutes. If the site says no, that change is dropped and the reason is shown. If it refuses the key, everything stops until it is connected again; waiting changes are kept.
- **Jobs** run one at a time. Vector asks for the next one every minute, or at once when the site posts to `/nudge` through the door (a question from the watch). An outcome is saved before it is reported. After a restart, saved outcomes go out first and are not run again. A job that was cut off is claimed again; the first claim says `started`, so the site releases it at once.
- **Leases** last 20 minutes. A handler is stopped at 18. If a lease was lost anyway, the result is kept and used if the same job comes back.
- **Quitting** doesn't ask about running jobs, because they resume.

## Add a job

Add a handler to `handlers` in `src/life/jobs.ts`. Vector only claims kinds that have one.

```ts
handlers['diet.week'] = {
  async run(job, { step, infer, call }) {
    const text = await step('draft', () => infer(system, prompt))
    await call('plan', { items: toItems(text, job.id) })
    return { planned: true }
  },
}
```

- Put slow or costly work in `step(name, fn)`. When the job runs again, a finished step returns its saved value (JSON) instead of running.
- A crash between an effect and the end of its step repeats the effect. Build `sourceId` from the job, not from the time or a random number, so the site updates instead of adding.
- For what doesn't fit the site's shared records, `pillar('diet/pantry', input, schema)` posts to the pillar's own `/api/diet/pantry` with the same key and rules.
- `infer` asks ChatGPT, and Claude while ChatGPT is at its usage limit. Name a model to get only that one.
- Pass `signal` to anything else that takes long.
- Throw an error to fail. The site gets the message and decides whether to offer the job again. Finished steps are kept.
- Check model output against `inputs` in `contract.ts` before sending it.
