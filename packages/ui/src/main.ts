import "@inkshine/editor-core/styles.css";
import { mount } from "svelte";
import App from "./App.svelte";
import "./app.css";

const target = document.getElementById("app");
if (!target) throw new Error("Missing #app container");

mount(App, { target });
