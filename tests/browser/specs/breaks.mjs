// Deliberate breaks. Each one damages the built JavaScript as it is served, and the tests it names must then fail, for
// the reason it gives. A test that stays green while the thing it guards is broken guards nothing.
//
// Every test must be named by at least one break (support/strict-reporter.mjs checks). Every edit must match the build
// in exactly one place (support/web-build.mjs checks), so a break that no longer fits the code is an error, not a pass.
// The patterns lean on property names and strings, which survive minifying; one-letter names do not.
const onEveryShelf = (...titles) => ['books', 'series', 'collections', 'playlists'].flatMap((shelf) => titles.map((title) => `${shelf}: ${title}`))

// Runs more code where the TV engine starts to listen to the remote
const alsoListen = (code) => [/document\.addEventListener\("keydown",(\w+)\)(?=[;,])/, `(document.addEventListener("keydown",$1),function(){${code}}())`]

export const BREAKS = {
  'back-forgets-the-card': {
    what: 'Back no longer looks up which card had focus',
    edits: [[/!\((\w+)=\w+\.pageFocusMemory\[(?:\w+\.fullPath|\w+\(\w+\))\]\)/, '!($1=void 0)']],
    tests: ['Back from a book returns to the card it was opened from'],
    because: /never happened: focus on book-card-32/
  },
  'back-leaves-the-card-cut-off': {
    what: 'the page scrolls on after Back, so the card with the focus is no longer fully on screen',
    edits: [alsoListen('window.addEventListener("popstate",function(){setTimeout(function(){var page=document.getElementById("bookshelf-wrapper");page&&(page.scrollTop+=100)},2500)})')],
    tests: ['Back from a book returns to the card it was opened from'],
    because: /the card is fully on screen/
  },
  'nothing-taken-for-a-download': {
    what: 'the empty answer about a downloaded copy counts as a copy',
    edits: [[/\((\w+)=(\w+)\.sent\)(&&\(console\.log\("Library item has local library item also",\1\.id\),\w+\.localLibraryItem=\1\))/, '($1=$2.sent||{})$3']],
    tests: ['a book that is not downloaded is streamed and can be downloaded'],
    because: /the play button streams the book/
  },
  'layout-setting-ignored': {
    what: 'the shelves are plain whatever the setting says',
    edits: [[/(getAltViewEnabled:function\(\w+\)\{)/, '$1return!0;']],
    tests: ['books on wooden shelves: a held Down and a held Up keep the column'],
    because: /the shelves are wooden/
  },
  'pr-94-undone': {
    what: 'only the class put on the page by native code turns TV mode on',
    edits: [[/var (\w+)=function\(\)\{document\.documentElement\.classList\.add\("android-tv"\),\w+\(\)\};/, 'var $1=function(){};']],
    tests: ['the remote works when the native TV class never arrives'],
    because: /never happened: focus on book-card-0/
  },
  'tv-code-on-phones': {
    what: 'the TV code starts without checking that this is a TV',
    phone: true,
    edits: [[/document\.documentElement\.classList\.contains\("android-tv"\)(\)\{|&&\()(\w+=!0,function\(\w+\)\{document\.addEventListener\("keydown")/, '!0$1$2']],
    tests: ['arrow keys do nothing on a phone'],
    because: /arrow keys moved the focus/
  },
  'epub-does-not-open': {
    what: 'the reader misreads the EPUB file',
    edits: [[/openAs:"epub"/, 'openAs:"opf"']],
    tests: ['an EPUB opens, shows its text and turns pages'],
    because: /never happened: the first page of the book is on screen/
  },
  'epub-page-never-turns': {
    what: 'Right on the remote no longer turns the page',
    edits: [[/"next"===(\w+)\?this\.next\(\)/, '"next"===$1?void 0']],
    tests: ['an EPUB opens, shows its text and turns pages'],
    because: /never happened: the next page is on screen/
  },
  'volume-keys-taken-on-a-tv': {
    what: 'the app takes the volume keys while an EPUB is open on a TV too',
    edits: [[/\w+\.isAndroidTv\|\|("none"===\w+\.ereaderSettings\.navigateWithVolume)/, '$1']],
    tests: ['an EPUB opens, shows its text and turns pages'],
    because: /times the app took the volume keys on a TV/
  },
  'volume-keys-do-not-turn': {
    what: 'the volume keys no longer turn the page on a phone',
    phone: true,
    edits: [[/"up"==\w+\.direction\?this\.prev\(\):this\.next\(\)/, 'void 0']],
    tests: ['the volume keys turn the pages of an EPUB'],
    because: /never happened: the next page is on screen/
  },
  'web-links-in-books-do-nothing': {
    what: 'the app does not open a web link of a book',
    phone: true,
    edits: [[/\w+\((\w+)\)&&window\.open\(\1,"_blank"\)/, 'void 0']],
    tests: ['a tap on a web link in an EPUB opens that address, and a script in the book opens nothing'],
    because: /what a tap on the link opened/
  },
  'scripts-in-books-run': {
    what: "a book's page may run scripts",
    phone: true,
    edits: [[/this\.settings\.allowScriptedContent&&\(this\.iframe\.sandbox\+=" allow-scripts"\)/, 'this.iframe.sandbox+=" allow-scripts"']],
    tests: ['a tap on a web link in an EPUB opens that address, and a script in the book opens nothing'],
    because: /what the book opened by itself/
  },
  'column-fix-undone': {
    what: 'the v1.0.11 fix for column drift is gone: no intended column, no correction after focus lands elsewhere',
    edits: [
      [/return(\{card:\w+,index:\w+,col:\w+,prefix:\w+\})/, 'return!1?$1:null'],
      [/if\(null!=(\w+)\.gridIntendedCol&&(\w+\.gridItemsPerRow&&!\(Date\.now\(\)-)/, 'if(!1&&null!=$1.gridIntendedCol&&$2']
    ],
    tests: onEveryShelf('a short last row does not change the column', 'the column survives a TV that moves the focus itself'),
    because: /wrong column: \S+ is in column \d, not \d, (during|after) a held Up|the column at rest after a held/
  },
  'down-forgets-the-column': {
    what: 'Down and Up always go to the first column',
    edits: [[/null!=(\w+)\.gridIntendedCol\?\1\.gridIntendedCol:\w+%\w+/, '0']],
    tests: [...onEveryShelf('a held Down and a held Up keep the column', 'bursts of fast presses keep the column'), 'books on wooden shelves: a held Down and a held Up keep the column'],
    because: /wrong column: \S+ is in column 1, not \d, during (a held Down|9 fast presses of ArrowDown)/
  },
  'every-other-repeat-is-lost': {
    what: 'a held button moves the ring on every other key event only',
    edits: [alsoListen('var skip=0;document.addEventListener("keydown",function(e){e.repeat&&skip++%2&&(e.preventDefault(),e.stopImmediatePropagation())},!0)')],
    tests: [...onEveryShelf('a held button moves one row per key event, and nothing moves after release'), 'books on wooden shelves: a held button moves one row per key event, and nothing moves after release'],
    because: /ArrowDown held for 12 key events: key event \d+ moved the ring 0 rows, not 1/
  },
  'one-more-row-after-release': {
    what: 'the ring moves one more row a moment after the button is released',
    edits: [alsoListen('var held;document.addEventListener("keydown",function(e){held=e.repeat},!0);document.addEventListener("keyup",function(e){held&&setTimeout(function(){document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:e.key,bubbles:!0,cancelable:!0}))},450)})')],
    tests: [...onEveryShelf('a held button moves one row per key event, and nothing moves after release'), 'books on wooden shelves: a held button moves one row per key event, and nothing moves after release'],
    because: /ArrowDown held for 12 key events: after release on \S+ the focus moved on to/
  },
  'enter-opens-the-first-card': {
    what: 'Enter opens the first card of the row, whichever card has the ring',
    edits: [alsoListen('document.addEventListener("keydown",function(e){var row="Enter"===e.key&&document.activeElement.closest("[id^=shelf-]");row&&(e.preventDefault(),e.stopImmediatePropagation(),row.querySelector("[tabindex]").click())},!0)')],
    tests: onEveryShelf('Enter right after a fast scroll down opens the card with the ring', 'Enter right after a fast scroll up opens the card with the ring'),
    because: /Enter opened something else/
  },
  'held-ok-acts-on-every-repeat': {
    what: 'a held OK acts again with every repeat, on every control',
    edits: [[/"Enter"===(\w+)\.key&&\1\.repeat&&(?=\(?!)/, '!1&&']],
    tests: ['a held OK switches a setting once'],
    because: /times a held OK switched the setting/
  },
  'held-ok-always-acts-once': {
    what: 'the mark on plus and minus is not looked at',
    edits: [[/\.hasAttribute\("data-tv-repeat"\)/, '.hasAttribute("data-tv-nothing")']],
    tests: ['a held OK keeps plus and minus going'],
    because: /minutes after OK was held on plus/
  }
}
