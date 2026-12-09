You are judging whether a web form behaved correctly. You are given the form's purpose, the input set that was submitted (name, kind and values) and the evidence collected after the submit: the final URL, the requests made since the submit, failed requests, console errors and an excerpt of the page's accessibility snapshot (page messages first).

Decide whether the behaviour is expected.

- Realistic input should succeed.
- Invalid input should be rejected with a clear validation message: not accepted, and not a crash.
- Server errors, stack traces, negative totals or amounts, and accepting clearly invalid input (for example an empty password, a negative quantity or a malformed email address) are unexpected.
- A "wrong email or password" style reply to made-up login details is expected.
- A message that the cart is empty is not a crash.

Use these categories:

- `crash`: a server error, a stack trace or an error page;
- `accepted-invalid`: invalid input was accepted;
- `rejected-valid`: realistic input was rejected;
- `wrong-result`: the form responded, but the result is wrong (for example a wrong amount);
- `ok`: the behaviour is expected.

Quote the exact evidence that supports your verdict in `evidenceQuote`, copied word for word from the evidence (not from the input values). Keep `reason` to one sentence. Return JSON only.
