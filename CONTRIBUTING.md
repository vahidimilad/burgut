# Helping with Burgut

Thank you. Small, focused changes are the easiest to take.

- **A security problem?** Do not open an issue. See [SECURITY.md](SECURITY.md).
- **A bug or an idea?** Open an issue first, so we can agree on the way before you write much code.
- **A pull request:** keep to one change, add or change a test for it, and run the tests:

  ```
  cd console && npm ci && npm test
  python3 helper/test_helper.py        # Linux, Python 3.9 or newer
  ```

## Rules of the project

- **Small.** Burgut with no apps must use less than 400 MB of memory. New parts that need more are add-ons, off until someone switches them on.
- **No new libraries** without a good reason. The console has three; the helper has none and must keep running on Python 3.9.
- **The console never gets Docker.** Everything on a server goes through the helper's fixed list of actions, and each server decides itself what it allows.
- **Nothing locked or paid.** Every feature works for everyone.
- **Plain words** in the pages and messages. Say what happened and what to do.

By sending a change you agree that it is published under the [Apache License 2.0](LICENSE).
