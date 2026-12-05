import Kernel from "@onkernel/sdk";
import OpenAI from "openai";

// One client per process. Both SDKs read their key from the environment.
const g = globalThis as unknown as { __kernel?: Kernel; __openai?: OpenAI };

export function kernel(): Kernel {
  if (!process.env.KERNEL_API_KEY) throw new Error("KERNEL_API_KEY is not set");
  return (g.__kernel ??= new Kernel());
}

export function openai(): OpenAI {
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY is not set");
  return (g.__openai ??= new OpenAI());
}

export const AGENT_MODEL = process.env.AGENT_MODEL ?? "gpt-6.1-terra";
export const JUDGE_MODEL = process.env.JUDGE_MODEL ?? "gpt-6-luna";
