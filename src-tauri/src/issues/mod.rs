//! The issues panel's sources: Plane (`plane`), GitHub Issues through `gh` (`github`) and
//! Divblox Delivery through its MCP proxy (`divblox`, read-only). All return data; TypeScript
//! writes it into `.dev/`.

pub(crate) mod divblox;
pub(crate) mod github;
pub(crate) mod plane;
