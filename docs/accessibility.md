# Accessibility: WCAG 2.2 AA

This document records how CDK's own interface meets every WCAG 2.2 level A and AA criterion, and how each was checked. The activities CDK builds are checked separately, by the kit's QA gate.

**Scope:** every screen and state of the installed app: the new project page with its format options and templates, the chat, the progress lines and working indicator, the build panel with QA findings, suggestions, the preview and the "Add to D2L" guide, My projects with rename, the Claude sign-in notice, and every error and recovery state. The app has no settings panel yet; when one is added, it gets the same scans and runs.

**How it is checked:**

- **Scan:** the Playwright specs in `front-end/e2e` run axe with every WCAG 2.0, 2.1 and 2.2 A and AA rule on each state, in Chromium and Firefox, and fail on a violation of any impact. No rule is turned off. `e2e/axe.ts` holds the scan.
- **Reflow:** `expectReflow` in `e2e/axe.ts` applies WCAG's text spacing and checks the page at 640 CSS pixels (the 1280-pixel window at 200%) and at 320 CSS pixels for sideways scrolling and text running out of its box.
- **Manual:** one full flow, from a new project to downloading a version, in the installed app: by keyboard alone, at 200% zoom with View > Zoom in, with Narrator, and with Windows animation effects turned off.
- **Inspection:** reading the code and stylesheets, for criteria a scan or a run can't decide.

Last run: 2026-12-06, CDK 0.2.0 installed from `CDK-Setup-0.2.0.exe` with the scripted agent, Narrator on Windows, run by Colton Peterson (buzzpe). Scans passed in Chromium and Firefox on the same date.

| Criterion | Level | Result | How checked |
|---|---|---|---|
| 1.1.1 Non-text Content | A | Pass | Scan. Icon buttons have names, decorative icons are `aria-hidden`. |
| 1.2.1 Audio-only and Video-only (Prerecorded) | A | Not applicable | Inspection. The interface has no audio or video. |
| 1.2.2 Captions (Prerecorded) | A | Not applicable | Inspection. No video. |
| 1.2.3 Audio Description or Media Alternative (Prerecorded) | A | Not applicable | Inspection. No video. |
| 1.2.4 Captions (Live) | AA | Not applicable | Inspection. No live media. |
| 1.2.5 Audio Description (Prerecorded) | AA | Not applicable | Inspection. No video. |
| 1.3.1 Info and Relationships | A | Pass | Scan, and Narrator run: headings, landmarks, lists, fieldsets and labels. |
| 1.3.2 Meaningful Sequence | A | Pass | Narrator run: reading order matches the visual order. |
| 1.3.3 Sensory Characteristics | A | Pass | Inspection. Instructions name controls by their text. |
| 1.3.4 Orientation | AA | Pass | Inspection. No orientation lock, and the layout works at 320 CSS pixels. |
| 1.3.5 Identify Input Purpose | AA | Not applicable | Inspection. No field collects information about the instructor. |
| 1.4.1 Use of Color | A | Pass | Inspection. QA severity has a text label, and links in text are underlined. |
| 1.4.2 Audio Control | A | Not applicable | Inspection. No audio. |
| 1.4.3 Contrast (Minimum) | AA | Pass | Scan, and inspection of every text colour pair in the stylesheets. The lowest is 4.76:1. |
| 1.4.4 Resize Text | AA | Pass | Reflow check at 200%, and the manual run at 200% with View > Zoom in. |
| 1.4.5 Images of Text | AA | Pass | Inspection. The logo letter is text. |
| 1.4.10 Reflow | AA | Pass | Reflow check at 320 CSS pixels on each screen. |
| 1.4.11 Non-text Contrast | AA | Pass | Inspection. Field borders 4.45:1, focus outline 4.76:1 or more on every background. |
| 1.4.12 Text Spacing | AA | Pass | Reflow check, which applies WCAG's text spacing. |
| 1.4.13 Content on Hover or Focus | AA | Pass | Inspection. The templates panel opens on click and closes with Esc. Tooltips are the browser's own. |
| 2.1.1 Keyboard | A | Pass | Keyboard-only run. File drop has the Attach files button. |
| 2.1.2 No Keyboard Trap | A | Pass | `accessibility.spec.ts` tabs into the preview and back out, and the keyboard-only run tabbed out of the activity both ways. The guide keeps focus until Close or Esc. |
| 2.1.4 Character Key Shortcuts | A | Not applicable | Inspection. No single-character shortcuts. |
| 2.2.1 Timing Adjustable | A | Not applicable | Inspection. No time limits on the instructor. |
| 2.2.2 Pause, Stop, Hide | A | Pass | Inspection. Progress and the elapsed time start from the instructor's own request and stop when it ends. The progress log pauses when scrolled up. |
| 2.3.1 Three Flashes or Below Threshold | A | Pass | Inspection. The only animation is a 1.5 second pulse, and it stops when Windows animation effects are off. |
| 2.4.1 Bypass Blocks | A | Pass | Scan and Narrator run: banner, navigation and main landmarks, and headings. |
| 2.4.2 Page Titled | A | Pass | Specs check the window title on each screen. |
| 2.4.3 Focus Order | A | Pass | Keyboard-only run. |
| 2.4.4 Link Purpose (In Context) | A | Pass | Scan, and inspection. Guide links say they open in the browser. |
| 2.4.5 Multiple Ways | AA | Pass | Inspection. My projects lists every project and is on every screen. |
| 2.4.6 Headings and Labels | AA | Pass | Narrator run. |
| 2.4.7 Focus Visible | AA | Pass | Keyboard-only run. Every control has a 3-pixel outline. |
| 2.4.11 Focus Not Obscured (Minimum) | AA | Pass | Keyboard-only run, and `templates.spec.ts`: the templates panel closes when focus moves past it. |
| 2.5.1 Pointer Gestures | A | Pass | Inspection. No multipoint or path gestures. |
| 2.5.2 Pointer Cancellation | A | Pass | Inspection. Native buttons and links act on release. |
| 2.5.3 Label in Name | A | Pass | Scan, and inspection of icon buttons. |
| 2.5.4 Motion Actuation | A | Not applicable | Inspection. Nothing responds to device motion. |
| 2.5.7 Dragging Movements | AA | Pass | Inspection. File drop has the Attach files button. |
| 2.5.8 Target Size (Minimum) | AA | Pass | Scan (`target-size`), and inspection. |
| 3.1.1 Language of Page | A | Pass | Scan. `lang="en"`. |
| 3.1.2 Language of Parts | AA | Pass | Inspection. The interface is in English. |
| 3.2.1 On Focus | A | Pass | Keyboard-only run. |
| 3.2.2 On Input | A | Pass | Inspection. Changing a set format asks first. |
| 3.2.3 Consistent Navigation | AA | Pass | Inspection. One header on every screen. |
| 3.2.4 Consistent Identification | AA | Pass | Inspection. |
| 3.2.6 Consistent Help | A | Pass | Inspection. Help is in the app menu on every screen. |
| 3.3.1 Error Identification | A | Pass | Specs cover each error state, and the Narrator run. |
| 3.3.2 Labels or Instructions | A | Pass | Scan. |
| 3.3.3 Error Suggestion | AA | Pass | Inspection. Each failure names its next step. |
| 3.3.4 Error Prevention (Legal, Financial, Data) | AA | Pass | Inspection. Changing a set format, which starts the activity over, asks first. |
| 3.3.7 Redundant Entry | A | Pass | Inspection. Drafts and attachments survive a failed send and a reload. |
| 3.3.8 Accessible Authentication (Minimum) | AA | Not applicable | Inspection. CDK has no sign-in of its own. Claude sign-in happens in the browser. |
| 4.1.2 Name, Role, Value | A | Pass | Scan, and the Narrator run. |
| 4.1.3 Status Messages | AA | Pass | Narrator run: progress lines, "Title saved.", errors and a finished build are each announced once, without moving focus. |

4.1.1 Parsing is obsolete in WCAG 2.2 and is not listed.

## Open problems

None open. Record each problem a run finds here, with its issue, until it is fixed.
## Version history screen reader check

Checked on December 11, 2026 with NVDA 2026.3.2 (portable, add-ons disabled), Google Chrome 158.0.8127.108 and Windows build 19045. NVDA's actual debug speech output was inspected while navigating the live browser UI with NVDA commands and Tab, Shift+Tab, arrow keys, Enter and Escape. This was a screen reader run, in addition to the automated accessibility scans.

The app ran locally with the scripted stub and its three-version example. No real Claude requests or D2L changes were made. This check covers the version-history controls in the browser; it does not establish D2L or packaged-app acceptance.

| Check | Result |
| --- | --- |
| Find Version with NVDA's next combo box command | Pass: NVDA reads the label, role, selected version, status and collapsed state. |
| Choose failed and ready earlier versions with arrow keys | Pass: NVDA announces the earlier-version notice and selected status. The failed build's QA message is announced as an alert. |
| Restore confirmation | Fixed and passed: initially Tab reached the confirmation button without reading the unsaved-work warning. The button now references the full warning with aria-describedby; NVDA reads it before confirmation. The opener also exposes its expanded state. |
| Cancel restoration | Pass: no new version; focus returns to Version and NVDA reads its selected value. |
| Confirm restoration | Pass: version 4 is selected, the latest-version notice is announced, and focus returns to Version with the restored-from label. |
| Back to latest | Pass: NVDA announces latest version 4 and the focused dropdown's value. |
| Download and D2L guide | Pass: NVDA reads the download link and guide button. The guide opens at its heading, reads the selected build number, and Escape returns to its opener. |
| Failed restore | Pass: with the local API stopped, NVDA announces the error; version 3 remains selected and focus returns to Version. The recovery text is readable in browse mode. |

Selected excerpts from NVDA's speech output (formatting commands omitted):

- Selecting a failed version: "You're viewing version 2. The latest is version 3."; "Version 2 · QA needs attention"; "alert, The QA check found problems in this build."
- Before the fix, confirmation focus: "Restore version, grouping, Restore version 1, button" (the warning was missing).
- After the fix, confirmation focus: "Restore version, grouping, Restore version 1, button, Restore version 1? It's saved as a new version. Work that isn't in a version yet is lost. Your other versions stay."
- Successful restore: "Viewing latest version 4."; "Version, combo box, Version 4 (latest) · Ready · restored from version 1, collapsed".
- Failed restore: "alert, The request could not be completed." Browse-mode reading includes "The request could not be completed., Try again later." The dropdown still reads "Version 3 · Ready".

To repeat, start the frontend stub with STUB_VERSION_HISTORY=1, open Version history example, and use NVDA's C command to reach Version. Press Enter to use the dropdown, Down to browse older versions, then Tab through Back to latest and Restore this version. Open confirmation, Tab to the confirmation button and check that the full warning is spoken. Cancel once, restore once, and check the selected version and focus. Stop the local API only for the failure check. The stub's download/preview fixture is shared across versions; the real-backend browser test separately verifies restored file contents.

Component and Chromium/Firefox browser coverage asserts that the confirmation button's accessible description contains the complete warning. Browser coverage also checks cancellation, restore errors, latest selection, focus and axe WCAG 2.2 A/AA rules.
