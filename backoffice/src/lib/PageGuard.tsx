import { Component, type ReactNode } from "react";

/**
 * Keeps a portal usable when one page hits an unexpected error: shows a message with Reload instead of unmounting the
 * whole app (a blank page that looks like being signed out). The error goes to the console for support.
 */
export class PageGuard extends Component<{ children: ReactNode; resetKey?: string }, { error: Error | null; key?: string }> {
  state: { error: Error | null; key?: string } = { error: null, key: this.props.resetKey };
  static getDerivedStateFromError(error: Error) { return { error }; }
  static getDerivedStateFromProps(p: { resetKey?: string }, s: { error: Error | null; key?: string }) { return p.resetKey !== s.key ? { error: null, key: p.resetKey } : null; }
  componentDidCatch(error: Error) { console.error("page error", error); }
  render() {
    if (!this.state.error) return this.props.children;
    return <div className="card" style={{ margin: 16 }}><h3>This page hit a problem</h3>
      <p className="mute">You're still signed in. Nothing was changed.</p>
      <button className="btn" onClick={() => this.setState({ error: null })}>Reload this page</button></div>;
  }
}
