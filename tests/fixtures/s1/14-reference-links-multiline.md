# Reference Links and Multiline Titles

Valid reference link: [CodeMirror Docs][cm-docs].

Undefined reference link: [Not Defined][missing-ref] (must not crash or mis-render).

Multiline link text and title (tests RangeError crash class when decorations cross newlines):

[This link text
spans two lines](https://codemirror.net/ "Title that
also spans two lines")

[cm-docs]: https://codemirror.net/docs/ "CodeMirror Documentation"
