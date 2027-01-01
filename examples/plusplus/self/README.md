# Simon++ reads its own source

[parse.simon](parse.simon) contains the scanner, grammar, predictive parser and output handler. The input is raw text, including the scanner and parser themselves. The output is a sequence of positioned tokens and nested syntax events. No host capability is granted.

## Run

From the repository root after npm ci and npm run build, run any of these commands.

```sh
node examples/plusplus/self/engine.mjs
node examples/plusplus/self/engine.mjs examples/plusplus/score.simon
node examples/plusplus/self/engine.mjs --tree > tree.json
node examples/plusplus/self/verify.mjs
```

With no filename the driver reads parse.simon and lists its declarations. With --tree it prints the complete JSON result including the metrics. A syntax error reports a one-based line and UTF-16 column and returns a nonzero exit code. Treat any partial events on failure as diagnostic data only.

## Where the language boundary lies

The existing TypeScript runtime checks the parser programme once and evaluates its handler. The Node driver reads a file and passes a single source string. The SIMON programme decides where every token starts and ends, what grammar rule to expand and when to reject an unexpected token. The driver neither supplies tokens nor makes parsing decisions.

This is a self-parsing subset. The reference implementation is still needed to bootstrap and execute SIMON. The new parser does not resolve names, check types, compile its output or execute the file it reads.

## Reading the output

1. Each token stores its kind, original spelling and a half-open UTF-16 interval. The final eof token has an empty interval. Whitespace and line comments are skipped. Escaped strings retain their spelling.
2. The top of the pending list is the next grammar symbol. A production replaces it with its right-hand side. A terminal consumes one token. Repeated operators are represented as ordered sequences within precedence levels.
3. An event such as Function opens a node at the current token index. A token event consumes the indexed token. A close event ends the innermost node immediately before its index. A complete tree is a balanced sequence covering every token exactly once. Top-level nodes form a forest under an implicit programme root.
4. For a node opened at i and closed at j, its source span runs from tokens[i].start through tokens[j-1].end, exclusive. Use the original source slice to retain comments inside that span.

## Coverage and limits

The supported grammar includes type aliases, record and generic type syntax, functions, handlers, parameters, defaults, let bindings, expression bodies, lists, records and record updates, calls, field access, conditional expressions, match arms with grouped alternatives, and the arithmetic and logical operators used by this file.

It does not yet implement the entire SIMON grammar. Examples outside the subset include module imports and exports, variant declarations, record destructuring patterns, rational literals, typed holes and Unicode escape notation. Newlines are whitespace here. Some forms accepted by the prototype can be rejected by the full compiler. Use the reference checker for production validation.

The driver uses a local offline profile. It allows 32,768 UTF-16 units per string, a 32,768-byte bootstrap source, 12,000 bootstrap AST nodes, 400,000 list elements, 30 million fuel, 1.5 million tracked allocations and 8 million output state bytes. The standard event input byte limit still applies. The scanner allows twice the source length plus two transitions. The parser allows 64 transitions per token plus eight, subject to the list and fuel ceilings. Deep nesting may exhaust fuel earlier because each step copies part of the pending list. Reader, live and ordinary checkPure defaults are unchanged.

## Evidence

[verify.mjs](verify.mjs) compares all significant token kinds, spellings and offsets with the existing lexer. It checks declaration names, kinds and boundaries, and the distinct spans of let bindings, if expressions, match expressions, record literals and record updates against the reference AST. It also checks the event nesting and a multiplication precedence fixture.

The original self-parse produced 2,992 significant tokens, 26 declarations, 113 checked inner spans and 18,865 events. Rebuilding the source by joining token spellings with spaces produced the identical event stream. Both passes are independently compared with the reference. The suite also covers the four sibling programmes, Unicode, CRLF and twelve malformed inputs. It runs as part of npm test.
