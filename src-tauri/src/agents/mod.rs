//! Commands (agents) in terminals: setting them up (`agent_setup`), the endpoint through which an agent
//! opens its own terminal windows (`agent_windows`), its MCP server (`mcp`), what agents run to reach
//! it (`bridge`), and reopening a conversation (`resume`).

pub(crate) mod agent_setup;
pub(crate) mod agent_windows;
pub mod bridge;
pub(crate) mod mcp;
pub(crate) mod resume;
