// Counts the work the fakes still owe the page (a server reply, a native answer, a file). While any is owed the app's
// clock stands still, so a slow machine can never turn into a slow server.
export class Activity {
  constructor() {
    this.open = 0
    this.begun = 0
    this.waiting = []
  }

  begin() {
    this.open++
    this.begun++
    let done = false
    return () => {
      if (done) return
      done = true
      this.open--
      this.waiting.splice(0).forEach((resolve) => resolve())
    }
  }

  // Waits until nothing is owed. check() runs after every piece of work that ends, and can throw to give up: a page that
  // asks again before the last answer is fully in always has something open.
  async idle(check) {
    while (this.open) {
      await new Promise((resolve) => this.waiting.push(resolve))
      check()
    }
  }
}
