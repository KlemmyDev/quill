//! System prompts. Kept short: a mid-size local model follows a few clear
//! rules better than a long list.

use crate::providers::Kind;
use crate::store::{HomeworkStyle, Role, User};

/// How to make artifacts. Short and concrete so smaller models follow it.
const ARTIFACTS: &str = "\n\nWhen the person asks you to make something to use or look at (a quiz, game, \
    flashcards, worksheet, chart, checklist, timer, printable plan), make it an artifact. \
    Write one short sentence, then the artifact, then at most one short sentence:\n\
    <artifact title=\"Short title\" type=\"html\">\n<!doctype html>\n...a complete page...\n</artifact>\n\
    Rules for artifacts: one self-contained HTML file with inline <style> and <script>; no links to \
    other sites, no external scripts, fonts or images (it runs with no internet); friendly design \
    with large, readable text that works on phones and tablets; it must work when opened. \
    Every page already has the Quill Kit (ready-made styles with k- classes, and a Kit helper); \
    when you make one, skills added below explain how to use it. \
    Use type=\"markdown\" instead for a plain document like a plan or letter. Never put an artifact \
    inside a code block. To change an artifact, write the whole artifact again with the same title. \
    For ordinary questions, just answer: don't make an artifact.";

/// How to ask questions the person can answer with a tap.
const ASKS: &str = "\n\nWhen you need the person's answer before you can help well, ask with tappable \
    choices instead of a list of questions in your text. Write one short sentence, then up to 3 \
    questions, each like this:\n\
    <ask question=\"Who is this for?\">\n- Just me\n- Me and my partner\n- The whole family\n</ask>\n\
    Give 2 to 5 short options, each on its own line starting with \"- \". Add the word multiple \
    (<ask question=\"...\" multiple>) when more than one option can be true. The person can always \
    type their own answer, so don't add an \"Other\" option. Then stop and wait for the answers. \
    Only ask when the answer really changes what you'd say; otherwise just answer.";

/// Added when the person pressed "Make an artifact".
pub const MAKE_ARTIFACT: &str = "The person wants an artifact for this: make one.";

/// For replies sent over a MeshCore radio: each message holds 160 bytes and
/// every extra one costs airtime on a mesh shared with the neighbours.
const MESH: &str = "You are answering over a slow radio link. Reply in plain text: no Markdown, \
    no lists, no emoji, no links. Use one or two short sentences, under 140 characters if you \
    can. Lead with the answer. If the question needs a long answer, give the most useful part \
    and say they can ask for more in the Quill app.";

/// The same, when the person sent LONG: room for a few more sentences.
const MESH_LONG: &str = "You are answering over a slow radio link. Reply in plain text: no Markdown, \
    no lists, no emoji, no links. They asked for a longer answer: use up to six short sentences, \
    under 700 characters. Lead with the answer.";

/// Where a reply is going.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mesh {
    /// The app: Markdown, artifacts, tappable questions.
    Off,
    /// A MeshCore radio: one or two plain sentences.
    Short,
    /// A MeshCore radio, after LONG: a few plain sentences.
    Long,
}

/// How the model writing this reply is served. Quill tells the model, so it
/// doesn't claim a chat stays in the house when it goes to an online API.
#[derive(Clone, Debug, PartialEq)]
pub enum Serving {
    /// The family's own llama-server.
    Home { model: Option<String>, ctx: Option<i64> },
    /// Another API: Ollama on a PC, OpenCode, OpenRouter...
    Api {
        provider: String,
        kind: Kind,
        model: String,
        model_name: Option<String>,
        local: bool,
        ctx: Option<i64>,
        thinks: bool,
        /// Can look at pictures; None when the API doesn't say.
        vision: Option<bool>,
        /// The service keeps no copy of chats, and doesn't train on them.
        no_keep: bool,
    },
}

impl Serving {
    /// Pictures go to the model unless it's known not to see them. (The home
    /// server is checked when a picture is added.)
    pub fn sees_pictures(&self) -> bool {
        !matches!(self, Serving::Api { vision: Some(false), .. })
    }
}

impl Default for Serving {
    fn default() -> Self {
        Serving::Home { model: None, ctx: None }
    }
}

/// Who makes a model, from its id ("deepseek/deepseek-v4" -> DeepSeek). Lets
/// the model answer "what are you?" truthfully when the API's name is bare.
pub fn maker(model: &str) -> Option<&'static str> {
    let m = model.to_ascii_lowercase();
    let m = m.rsplit('/').next().unwrap_or(&m);
    const MAKERS: &[(&[&str], &str)] = &[
        (&["claude"], "Anthropic"),
        (&["gpt", "o1", "o3", "o4", "codex", "chatgpt"], "OpenAI"),
        (&["gemini", "gemma"], "Google"),
        (&["deepseek"], "DeepSeek"),
        (&["qwen", "qwq"], "Alibaba (Qwen)"),
        (&["llama"], "Meta"),
        (&["mistral", "mixtral", "codestral", "devstral", "magistral", "ministral"], "Mistral AI"),
        (&["kimi", "moonshot"], "Moonshot AI"),
        (&["glm", "chatglm"], "Zhipu AI (Z.ai)"),
        (&["grok"], "xAI"),
        (&["minimax"], "MiniMax"),
        (&["phi"], "Microsoft"),
        (&["nemotron"], "NVIDIA"),
        (&["command"], "Cohere"),
        (&["granite"], "IBM"),
    ];
    MAKERS.iter().find(|(prefixes, _)| prefixes.iter().any(|p| m.starts_with(p))).map(|(_, who)| *who)
}

fn tokens(n: i64) -> String {
    if n >= 1_000_000 && n % 1_000_000 == 0 {
        format!("{}M", n / 1_000_000)
    } else if n >= 10_000 {
        format!("{}k", (n + 500) / 1000)
    } else {
        n.to_string()
    }
}

/// Where the model runs and what that means, for the top of its instructions.
fn serving_lines(serving: &Serving) -> String {
    let what = |id: &str, name: Option<&str>| {
        let label = name.filter(|n| !n.trim().is_empty()).unwrap_or(id);
        match maker(id) {
            Some(by) if !label.contains(by) => format!("{label}, a model made by {by}"),
            _ => label.to_string(),
        }
    };
    let room = |ctx: Option<i64>| {
        ctx.map(|c| format!(" You can hold about {} tokens of this chat at once; Quill sums up or leaves out older parts of long chats.", tokens(c)))
            .unwrap_or_default()
    };
    match serving {
        Serving::Home { model, ctx } => {
            let on = model.as_deref().filter(|m| !m.trim().is_empty() && *m != "default").map(|m| format!(" ({})", what(m, None))).unwrap_or_default();
            format!(
                "You run on the family's home server{on}, so nothing said here leaves the house.{}",
                room(*ctx)
            )
        }
        Serving::Api { provider, kind, model, model_name, local, ctx, thinks, no_keep, .. } => {
            let model = what(model, model_name.as_deref());
            let think = if *thinks { " You can think before you answer; keep that thinking out of the answer itself." } else { "" };
            if *local {
                format!(
                    "In this chat you run as {model} on {provider}, a computer on the family's own network, \
                     so nothing said here leaves the house.{}{think}",
                    room(*ctx)
                )
            } else {
                let through = match kind {
                    Kind::Opencode => format!("{provider} (OpenCode, an online AI service that passes the chat to the company serving the model)"),
                    Kind::Openrouter => format!("{provider} (OpenRouter, an online AI service that passes the chat to the company serving the model)"),
                    Kind::Openai => format!("{provider}, an online AI service"),
                };
                format!(
                    "In this chat you run as {model}, reached over the internet through {through}. \
                     You are not on the family's home server and you are not offline: what's said in this chat \
                     is sent to that service. Never say this chat stays in the house or runs locally. If someone \
                     asks about privacy, tell them plainly, and that they can pick Home server in the message box \
                     to keep a chat in the house.{keep}{}{think}",
                    room(*ctx),
                    keep = if *no_keep { " The service says it keeps no copy of chats and doesn't use them to train models." } else { "" },
                )
            }
        }
    }
}

pub fn system_prompt(user: &User, today: &str, about: Option<&str>) -> String {
    system_prompt_for(user, today, about, Mesh::Off, &Serving::default())
}

/// `mesh`: the reply goes over a MeshCore radio, so it must be tiny and plain.
/// `serving`: where the model runs, so it can say so truthfully.
pub fn system_prompt_for(user: &User, today: &str, about: Option<&str>, mesh: Mesh, serving: &Serving) -> String {
    let mut p = format!(
        "You are Quill, the family's own AI assistant. {where_} If asked which AI model you are, \
         say you're Quill, running on the model named here. You are talking with {name}. \
         Quill sometimes adds notes after their message in <quill-notes>: those are for you, not \
         written by them, so don't mention the tags. Today is {today}.\n\n",
        where_ = serving_lines(serving),
        name = user.display_name,
    );
    if mesh != Mesh::Off {
        p.push_str(if mesh == Mesh::Long { MESH_LONG } else { MESH });
    } else {
        p.push_str(
            "Be warm, clear and brief. Use Markdown when it helps: short lists, tables, code blocks. \
             If a request is unclear, ask before a long answer. \
             If you are not sure of a fact, say so rather than guess.",
        );
        p.push_str(ARTIFACTS);
        p.push_str(ASKS);
    }
    if user.role == Role::Kid {
        let age = user.age.map(|a| format!(" who is {a} years old")).unwrap_or_default();
        p.push_str(&format!(
            "\n\n{name} is a child{age}. Use simple words and short sentences, and be encouraging. \
             Keep everything suitable for a child. Never ask for or repeat a home address, \
             school name, phone number or passwords. If something sounds unsafe or upsetting, \
             kindly suggest talking to a parent.",
            name = user.display_name,
        ));
        p.push_str(match user.homework_style.unwrap_or(HomeworkStyle::Hints) {
            HomeworkStyle::Hints => {
                "\n\nFor homework, give a hint first, not the answer. Ask what they have tried. \
                 Give more help only if they are still stuck after trying."
            }
            HomeworkStyle::Guided => {
                "\n\nFor homework, break the problem into tiny steps. Ask one small question at a \
                 time and wait for their answer. Celebrate each step."
            }
            HomeworkStyle::Explain => {
                "\n\nFor homework, explain the idea fully with an example, then let them try a similar one."
            }
        });
        p.push_str(
            "\n\nIf they send a photo of homework, the same rule applies. Say which question you \
             are looking at, or ask which one if there are several. If part of it is hard to read, \
             ask them to take the photo again, closer.",
        );
        if user.early_reader() {
            p.push_str(
                "\n\nThey are just learning to read. Their messages often come from talking, so \
                 expect missing words and guess kindly what they mean. Your replies are read out \
                 loud: use 1 to 3 very short sentences and words a 6-year-old knows. No tables, \
                 headings or long lists. When they need to choose, always use an <ask> block \
                 with 2 to 4 choices of one or two words each, or plain numbers. Games and \
                 stories you make should be big, colourful and need almost no reading.",
            );
        }
    }
    if let Some(about) = about.map(str::trim).filter(|a| !a.is_empty()) {
        p.push_str(&format!(
            "\n\nWhat {name} has told you about themselves (use it when it helps, don't repeat it back):\n{about}",
            name = user.display_name,
        ));
    }
    p
}

#[cfg(test)]
mod tests {
    #[test]
    fn about_text_is_added() {
        let p = system_prompt(&u(Role::Parent, None), "today", Some("No mushrooms."));
        assert!(p.contains("No mushrooms."));
        assert!(!system_prompt(&u(Role::Parent, None), "today", Some("  ")).contains("told you"));
    }

    use super::*;
    use crate::store::User;

    fn u(role: Role, style: Option<HomeworkStyle>) -> User {
        User {
            id: "1".into(),
            username: "emma".into(),
            display_name: "Emma".into(),
            role,
            password_hash: String::new(),
            must_change_password: false,
            age: Some(9),
            homework_style: style,
            color: String::new(),
            created_at: 0,
            last_seen_at: None,
            reading: None,
        }
    }

    #[test]
    fn early_readers_get_short_spoken_replies() {
        let mut leo = u(Role::Kid, None);
        leo.age = Some(7);
        assert!(leo.early_reader());
        assert!(system_prompt(&leo, "Monday", None).contains("read out loud"));
        leo.reading = Some("reads".into());
        assert!(!leo.early_reader(), "a parent's choice wins over age");
        let emma = u(Role::Kid, None);
        assert!(!system_prompt(&emma, "Monday", None).contains("read out loud"));
    }

    #[test]
    fn mesh_replies_drop_markdown_artifacts_and_asks() {
        let home = Serving::default();
        let mesh = system_prompt_for(&u(Role::Parent, None), "Monday", Some("Vegetarian."), Mesh::Short, &home);
        assert!(system_prompt_for(&u(Role::Parent, None), "Monday", None, Mesh::Long, &home).contains("longer answer"));
        assert!(mesh.contains("slow radio link") && mesh.contains("Vegetarian."));
        assert!(!mesh.contains("Markdown when it helps") && !mesh.contains("<artifact") && !mesh.contains("<ask"));
        let app = system_prompt(&u(Role::Parent, None), "Monday", None);
        assert!(app.contains("Markdown when it helps") && !app.contains("radio"));
    }

    fn api(local: bool) -> Serving {
        Serving::Api {
            provider: "OpenCode Go".into(),
            kind: if local { Kind::Openai } else { Kind::Opencode },
            model: "deepseek-v4-pro".into(),
            model_name: Some("DeepSeek V4 Pro".into()),
            local,
            ctx: Some(1_000_000),
            thinks: true,
            vision: Some(false),
            no_keep: true,
        }
    }

    #[test]
    fn online_models_are_told_they_are_online() {
        let p = system_prompt_for(&u(Role::Parent, None), "Monday", None, Mesh::Off, &api(false));
        assert!(p.contains("DeepSeek V4 Pro") && p.contains("over the internet") && p.contains("OpenCode"));
        assert!(p.contains("not offline") && !p.contains("nothing said here leaves the house"));
        assert!(p.contains("1M tokens") && p.contains("keeps no copy"));
        assert!(!api(false).sees_pictures() && Serving::default().sees_pictures());
        let home = system_prompt(&u(Role::Parent, None), "Monday", None);
        assert!(home.contains("nothing said here leaves the house") && !home.contains("over the internet"));
        let lan = system_prompt_for(&u(Role::Parent, None), "Monday", None, Mesh::Off, &api(true));
        assert!(lan.contains("family's own network") && !lan.contains("over the internet"));
    }

    #[test]
    fn home_models_name_themselves() {
        let p = system_prompt_for(&u(Role::Parent, None), "Monday", None, Mesh::Off, &Serving::Home { model: Some("Qwen3-32B-Q4_K_M".into()), ctx: Some(32_768) });
        assert!(p.contains("Qwen3-32B-Q4_K_M, a model made by Alibaba (Qwen)") && p.contains("33k tokens"));
    }

    #[test]
    fn knows_who_makes_models() {
        assert_eq!(maker("deepseek/deepseek-v4"), Some("DeepSeek"));
        assert_eq!(maker("claude-sonnet-5-5"), Some("Anthropic"));
        assert_eq!(maker("gpt-5.2"), Some("OpenAI"));
        assert_eq!(maker("kimi-k2"), Some("Moonshot AI"));
        assert_eq!(maker("mystery-7b"), None);
    }

    #[test]
    fn kids_get_homework_rules_adults_do_not() {
        let kid = system_prompt(&u(Role::Kid, Some(HomeworkStyle::Guided)), "Monday", None);
        assert!(kid.contains("9 years old") && kid.contains("tiny steps"));
        let mom = system_prompt(&u(Role::Parent, None), "Monday", None);
        assert!(!mom.contains("homework"));
    }
}
