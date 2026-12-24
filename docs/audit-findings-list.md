# climbOS audit: what is wrong, worst first

December 24, 2026. Five reviewers read the whole product, and I read your real reports. Together that is 143 findings, about 130 without the repeats. No paid test was run, so how often each one happens is not known. The codes (W1, E3) lead to the details in `docs/audit-2026-12-24.md`.

**What most of them have in common:** climbOS often reports its own doing as a fault of the thing you tested. It ends the visit, stops the button, invents the inbox, picks the wrong readers, and then the report blames your page.

A tick (✓) means it is fixed on the branch `newtest`. Nothing of it is live yet.

"Checked" means I read the code myself and it does this. The rest is the reviewers' finding.

## 1. The grade or the result is wrong

1. ✓ Main features can count as "found by nobody" because of a naming slip. Your job application lost up to 14 points: 65 (D) would be about 79 (C). R1, checked
2. ✓ climbOS ends a visit after 8 to 20 actions, then reports that the person "left because something was hard". Ten happy visitors get 77 where 87 is right. W1, checked
3. ✓ A small typo becomes "Critical" when the people who saw it left later for another reason. W2, checked
4. ✓ The writer of a website report is never told what climbOS did itself: stopped buttons, a server in Virginia, no sound, no swiping. W5, checked
5. ✓ The reader gets a private reason to open your email before seeing the inbox, so opens and replies are too high. E1
6. ✓ People who never opened the email still count in its grade. E4
7. ✓ An unrelated technical check "confirms" a problem, and later marks it as fixed. W9, checked
8. "Slow page" measures our own server, even when Google's real-visitor figure says the site is fast. W3
9. ✓ Some visitors are told that their internet is slow, then complain about your site. W4, checked
10. ✓ If success is a thank-you page, nobody can succeed, because climbOS stops the last button. W6, checked
11. Robot checks, blocks and our own crashes are graded as the site's fault. W7
12. ✓ A click that worked can be recorded as "nothing happened". W8, checked
13. ✓ Working LinkedIn and Amazon links can be listed as broken. W16, checked
14. ✓ A picture or PDF is marked down because its buttons don't work. D1
15. ✓ In uploaded prototype screens every click counts as right. D6
16. ✓ A banner counts as "not noticed" by people who never scrolled to it. A3
17. ✓ Everyone who clicks a sitelink lands on the main page, then complains about it. A4
18. ✓ About a quarter of a document's grade rates climbOS's own viewer. D11
19. ✓ "Solved their problem" for a support reply is a guess. D14
20. ✓ A normal answer, 3 of 5, is graded F. W10, checked

## 2. The wrong people

21. A bakery in Ohio or a plumber in Leeds gets visitors from Ghana, Japan and Norway. A2, P6
22. A student and a retired bus driver judge a proposal or pitch deck. D3, P17
23. Proposal readers aren't told that they are the client. D2
24. "Who would apply" is answered by people who couldn't do the job. D4
25. Nobody is told whether they know the sender, the company or the account. E2, A9
26. ✓ One or two people are sent "by mistake" on purpose, and still count in the grade. W19, D10

## 3. Names and blanks

27. ✓ Names in emails are filled in now, but the sender's blanks get the reader's name, and `[Position]` gets the reader's job. My new code has this mistake. It isn't live. E3
28. Search and catalog ads still show raw codes such as `{KeyWord:…}`. A1
29. Word files and decks still show `[Client Name]`. D19, P12
30. ✓ Unsubscribe, address and year codes from sending tools stay raw. E6
31. ✓ Attachments and pasted links are lost without a word. E5

## 4. climbOS adds things that aren't yours

32. ✓ A page test shows the file's name as a big heading. D8
33. ✓ A job post gets "Full-time" added, and is said to name a place when it doesn't. D16
34. ✓ A 12-minute video is shown as 30 seconds or gets an invented length. A7
35. ✓ PowerPoint charts and arrows vanish, with the wrong reason. D5
36. ✓ Readers are told what to dislike, then the report "finds" it. D9

## 5. The product around the tests

37. All customers together can run two tests at once, and the launch plan doesn't mention it. P1, checked
38. ✓ "Retest this" on an email plays the old text again and charges for it. P3, checked
39. ✓ A test that breaks on our side keeps the credit, and nobody is told. P8, checked
40. ✓ After a CV or email test, Home says there is nothing to fix. P2, checked
41. ✓ Home reports dropped grades that didn't drop. P4
42. ✓ Two unrelated emails are compared as before and after. P5
43. The first screen still asks for a website, and the assistant can't start without one. P10, P18
44. ✓ The website promises subject line comparisons that can't be started. P9
45. ✓ Deleting a test leaves its problems behind, also after the promised 30 days. P13
46. The planned CV and job application tests don't ask for the job ad. P7

The other findings are smaller: wording, outdated limits, missing comparisons and figures that sound surer than they are. All of them are in the audit file.

## Order of the fixes

1. Grades and severity: 1, 2, 3, 7, 9, 10, 13.
2. Tell every report's writer what climbOS did: 4, 14, and the inbox.
3. Emails and blanks: 5, 6, 27 to 31.
4. The right people, together with the new New test screen: 21 to 26, 43, 46.
5. Around the tests: 38 to 42, 44, 45.
6. Before sign-up opens: 37.
