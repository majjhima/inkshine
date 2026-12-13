# Fenced Code Blocks

```typescript
export interface ReviewComment {
  readonly id: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly body: string;
}
```

```python
def normalize_excerpt(lines: list[str]) -> str:
    return "\n".join(line.rstrip() for line in lines)
```

```rust
pub fn sum_lines(added: usize, removed: usize) -> usize {
    added.saturating_add(removed)
}
```

```json
{
  "editor": "inkshine",
  "modes": ["wysiwyg", "raw", "reading"]
}
```

```
Unlabelled fenced code block with plain text.
```
