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

1. Each token stores its kind, original `raw` spelling, decoded `value`, one-based source `line` and a half-open UTF-16 interval. The final eof token has an empty interval. Whitespace and line comments are skipped. A string's `raw` retains the quotes and escapes while `value` is the decoded content. A hole's `raw` retains the `?` prefix, `value` is the name, and the name occupies `[start+1,end)`. A rational literal keeps its original numerator, denominator and `r` suffix in both `raw` and `value`.
2. The top of the pending list is the next grammar symbol. A production replaces it with its right-hand side. A terminal consumes one token. Repeated operators are represented as ordered sequences within precedence levels.
3. An event such as Function opens a node at the current token index. A token event consumes the indexed token. A close event ends the innermost node immediately before its index. A complete tree is a balanced sequence covering every token exactly once. Top-level nodes form a forest under an implicit programme root.
4. For a node opened at i and closed at j, its source span runs from tokens[i].start through tokens[j-1].end, exclusive. Use the original source slice to retain comments inside that span.

## Coverage and limits

The supported grammar includes local module headers with dotted IDs and optional version text, imports with optional pins, aliases and grouped selections, exported type aliases, variants and functions, type aliases, nullary and record-payload variant declarations, unqualified and qualified variant construction, record and generic type syntax, functions, handlers, parameters, defaults, ordinary and record-destructuring let bindings, expression bodies, lists, records and record updates, calls, field access, conditional expressions, and match arms with grouped alternatives. Constructor, record, literal, identifier and wildcard patterns support renamed fields, shorthand and nesting. Contiguous rational literals, typed holes and Unicode escapes are tokenised, and rational literals and holes are parsed as atoms. The arithmetic and logical operators used by this file remain covered.

A plain named type after `=` remains an alias. A leading `|`, a following `|`, or a constructor record payload selects a variant, matching the reference decision. `if` and `match` scrutinees do not treat an uppercase identifier followed by their block brace as construction; a grouped scrutinee can still contain a constructor.

`module`, `import`, `export`, `version` and `as` remain contextual identifiers wherever the reference treats them as ordinary identifiers, including module segments, declaration names, parameters and local bindings. Module headers must precede imports and declarations, imports must precede declarations, duplicate or late headers are rejected, and handler exports fail. As in the reference, the `module`/`import` keywords and their first identifier, every dotted identifier segment, the version marker and its string, import pins and aliases including alias names, item aliases including their names, the opening brace of a grouped selection, and the export keyword and declaration keyword must stay on the same source line as the token they extend. Line comments and CRLF end that line; names and commas inside selection braces may span lines. Expression-bodied declarations whose first token after `=` is a contextual `module`, `import` or `export` identifier reject `EXPR_BODY_EMPTY` as in the reference, even when a parameter has that name; block bodies and other contextual parameter/expression names remain valid. Exported declaration nodes retain spans starting at `type` or `fn`, excluding the `export` marker. Module and import parsing is syntax only: pins stay text, remote and path imports are rejected, and no resolver, hash computation, disk/network access, grants or execution are performed. Alias-qualified type and expression references parse without requiring the imported module to exist.

The scanner keeps ordinary division separate from contiguous `n/dr` rationals. It preserves the original numerator and denominator spelling, rejects zero denominators, unsafe integers, repeated or attached malformed suffixes and decimal denominators, and matches the parser's rejection of unary minus directly on a rational literal, including nested unary operators and no-constructor `if`/`match` scrutinees. Typed holes preserve both the `?` prefix and the name; the reference checker reports them as incomplete and planning refuses to execute them. Escaped strings decode simple escapes and four-digit or braced Unicode forms, including paired UTF-16 surrogates, while rejecting invalid scalars, surrogates, hex digits and missing braces. Fixed-width hex escapes are read scalar-by-scalar through the cursor, so a following non-BMP emoji cannot split a surrogate pair during validation. Literal emoji and CRLF retain UTF-16 spans. The bounded `text.from_codepoint` helper supplies only validated scalar construction; scanning and validation remain in SIMON.

It does not yet implement the entire SIMON grammar. Examples outside the subset include qualified pipeline targets and named argument forms. Newlines are otherwise whitespace here, except for the contextual module/import boundaries described above. Some forms accepted by the prototype can be rejected by the full compiler. Use the reference checker for production validation.

The driver uses a local offline profile. It allows 32,768 UTF-16 units per string, a 32,768-byte bootstrap source, 12,000 bootstrap AST nodes, 400,000 list elements, 45 million fuel, 1.5 million tracked allocations and 8 million output state bytes. The standard event input byte limit still applies. The scanner allows twice the source length plus two transitions. The parser requests 64 transitions per token plus eight, capped at the existing 400,000-step list ceiling. Deep nesting may exhaust fuel earlier because each step copies part of the pending list. The local offline fuel ceiling was raised from 30 million at the accepted 003 base to 40 million for the initial module parser, then to 45 million for this boundary repair: the 003 base used 28,692,342 fuel on round trip, the initial module parser used 38,988,114, and the repaired parser uses 41,264,747 fuel and 914,394 allocations on round trip with the unchanged 25,912-byte source. All other limits remain unchanged, and reader, live and ordinary checkPure defaults are unchanged.

## Evidence

[verify.mjs](verify.mjs) compares every significant token's kind, `raw` spelling, decoded `value`, line and UTF-16 offsets with the existing lexer. It checks declaration names, kinds, export flags and boundaries, and the distinct spans of let bindings, if expressions, match expressions, record literals and record updates against the reference AST. Module IDs, optional versions, imports, pins, aliases, ordered items and item spans are compared, as are qualified type references. Constructor tags, payload field names and spans, variant constructions, binding names, destructuring, nested pattern kinds, field renaming, shorthand and wildcards are also compared. Rational atoms are compared by numerator, denominator, spelling and span; holes by name and span. It checks event nesting and a multiplication precedence fixture.

The SIMON event stream retains one `Arm` containing an ordered sequence of alternative patterns. The reference AST expands alternatives into repeated arms sharing a body. The verifier flattens the SIMON arm's patterns and compares them in order with the reference arm patterns; it does not duplicate tokens or syntax events.

The revised self-parse produced 8,036 significant tokens, 60 declarations, 332 checked inner spans and 44,389 events. It used 40,884,559 fuel and 889,931 allocations. Rebuilding the source by joining token spellings with spaces produced the identical event stream, using 41,264,747 fuel and 914,394 allocations. Both passes are independently compared with the reference. The suite also covers the four sibling programmes, five focused variant/pattern fixtures, module/import fixtures, line-boundary and contextual-parameter regressions, literal value/span fixtures, Unicode, CRLF and eighty-five malformed inputs. It runs as part of npm test.

The corpus probe covers 132 tracked example paths: 77 both accept, 44 both reject and 11 miss. Compared with the accepted 003 base, eight module-first paths newly parse with no regressions and no new false acceptances.
