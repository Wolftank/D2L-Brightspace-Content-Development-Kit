# F24 starter templates

The new-project composer has a compact Templates button beside Attach files. Its list overlays the form and takes no layout space when closed. Choosing a template only fills the draft; it never sends a request, changes the format choice, or removes attachments.

The picker supports Tab/Enter, Escape and outside-click dismissal. Escape and outside click restore focus to Templates. Choosing a template restores focus to the request box. Replacing a non-empty draft requires confirmation. The picker disappears once the first message exists.

## Verification

- Frontend: 111 unit/component tests passed, with typecheck and lint clean.
- Chromium and Firefox: all 16 selected browser cases passed, covering the picker, automatic/explicit formats, content-topic controls, attachment flow, and the existing copy/layout audit.
- Picker coverage includes replacement cancellation/acceptance, retained attachments, unchanged page layout, mobile overflow, focus return, and hiding after the first message and reload.
- Axe found no violations in the open template-picker state.
- The real-backend browser test uses the scripted agent. It verifies choosing, editing, sending and building a practice-quiz request; it does not establish real-model behavior.

## Real-agent acceptance still pending

The unbilled Claude sign-in probe reported that Claude Code is not signed in on the test computer. No real-agent requests were made. The five builds below must be run with Claude after sign-in and authorization, then their actual formats and QA results recorded before marking F24 complete.

| Template | Expected format | Result |
| --- | --- | --- |
| Practice quiz | SCORM (gradebook score) | Not run |
| Flashcards | Content topic (ungraded) | Not run |
| Matching activity | Content topic (local answer checks) | Not run |
| Branching scenario | Content topic (choices and consequences) | Not run |
| Case study with an answer key | Content topic (instructor-only answer key) | Not run |

Sample requests, with only the bracketed fields filled:

1. Create a 3-question practice quiz on cell division for Introduction to Biology. Give feedback on every answer, let students try again, and send the score to the gradebook.
2. Create flashcards for the key terms in cell division. Students flip each card to see the definition and can shuffle the deck. This isn't graded.
3. Create a matching activity where students match cell organelles to their functions. Show which matches are right when they check their answers.
4. Create a short scenario about a laboratory chemical spill where students make three decisions and see the consequences of each choice.
5. Create a case study on laboratory safety with four discussion questions. Students see the case and the questions, and instructors also see an answer key.
