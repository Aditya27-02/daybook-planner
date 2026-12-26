# Daybook

[![Tests](https://github.com/Reeju2019/daybook-planner/actions/workflows/tests.yml/badge.svg)](https://github.com/Reeju2019/daybook-planner/actions/workflows/tests.yml)

A planner for your day that keeps everything on your phone. No account, no ads, nothing to pay.

Write "dentist tomorrow at 9" and Daybook adds the appointment, reminds you an hour before, and plans the rest of the day around it.

<p>
  <img src="docs/images/today.png" width="240" alt="Today: a mountain trail that shows what is done, and the next task below it" />
  <img src="docs/images/chat.png" width="240" alt="Chat: an appointment added from one sentence, and the week as an answer" />
  <img src="docs/images/week.png" width="240" alt="Week: tasks placed around the fixed appointments" />
</p>

- **Your day in order.** Tasks, appointments, habits and breaks on one line. Slept badly? The plan gets shorter.
- **Write as you talk.** The chat understands plain English and much German: "eggs next time at Aldi", "move gym to Friday", "what's left today?"
- **Job search.** Applications, interviews and follow-ups, also from your spreadsheet.
- **Money, places, trips and learning**, if you want them.
- **An AI that stays on the phone**, if you want one. Daybook works out dates and sums itself. The AI only puts them into words.
- **Undo for everything** that Daybook adds on its own.

## What works, and what nobody has tried yet

| | |
| --- | --- |
| Android | Tried on a real Samsung phone. Other phones were only tried as pretend phones, the oldest with Android 11. |
| iPhone | A web app for viewing and editing, without reminders. Tested at iPhone size, but never in the real Safari. |
| Sync between two phones | Encrypted before it leaves the phone. You need your own free server, and nobody has set one up for real yet. |

If you try one of these, please [tell us how it went](https://github.com/Reeju2019/daybook-planner/issues).

## Try it in two minutes

You need [Node.js](https://nodejs.org) 24 or later. No phone, no server, no account.

```
npm ci
npm run typecheck
npm run dev
```

Open the address that it prints. Everything you type stays in that browser.

To put it on a phone, or to connect a watch, a calendar, mails or lights, read [docs/SETUP.md](docs/SETUP.md).

## Help wanted

Help is welcome, also from people who are new to open source. Start with a [good first issue](https://github.com/Reeju2019/daybook-planner/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) and read [CONTRIBUTING.md](CONTRIBUTING.md). Daybook misunderstood a sentence? [Send it to us](https://github.com/Reeju2019/daybook-planner/issues/new/choose): that is the easiest way to make it better.

## More to read

- [AGENTS.md](AGENTS.md): how Daybook works, the rules, and what we learned. For people and AI tools.
- [SECURITY.md](SECURITY.md): what is protected, and how.
- [Privacy table](apps/web/public/privacy.html): what is stored where, and who can see it.

## License

[MIT](LICENSE). The headings use the font Bricolage Grotesque under the [Open Font License](apps/web/src/fonts/OFL.txt).
