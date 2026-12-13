# Mermaid Diagrams

## Valid Flowchart

```mermaid
flowchart LR
  Editor["editor-core"] --> Adapter["WorkspaceAdapter"]
  Adapter --> Local["Local FS (Desktop)"]
  Adapter --> Remote["Remote API (Web)"]
```

## Valid Sequence Diagram

```mermaid
sequenceDiagram
  User->>inkshine: Add diff comment
  inkshine->>Agent: Export Markdown review
  Agent->>Repo: Apply patch
  Repo-->>inkshine: Silent live reload
```

## Intentionally Invalid Mermaid (Must Fail Gracefully)

```mermaid
flowchart INVALID_SYNTAX
  A ---> ---> B
```

Paragraph after Mermaid blocks.
