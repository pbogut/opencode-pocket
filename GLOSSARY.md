# OpenCode Pocket

Pocket lets you follow a terminal or open a conversation independently.

## Language

**Server**:
An OpenCode service that handles sessions and their requests. Several terminals can connect to the same server.
_Avoid_: Instance

**Terminal**:
One running OpenCode terminal interface. It can show a session or the home screen.
_Avoid_: Instance, agent

**Session**:
An OpenCode conversation. Several terminals can display the same session, and a session can remain available with no terminal open.

**Following**:
Pocket and a specific terminal share the same session selection.

**Independent**:
Pocket has its own session selection. Anyone viewing the same conversation still sees its messages.
