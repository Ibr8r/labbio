import { Redirect } from "expo-router";

/** A link to a page the app does not have yet, or one behind sign-in, opens the start screen. */
export default function NotFound() {
  return <Redirect href="/" />;
}
