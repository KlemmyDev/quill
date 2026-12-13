//! System prompts. Kept short: a mid-size local model follows a few clear
//! rules better than a long list.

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

pub fn system_prompt(user: &User, today: &str, about: Option<&str>) -> String {
    system_prompt_for(user, today, about, Mesh::Off)
}

/// `mesh`: the reply goes over a MeshCore radio, so it must be tiny and plain.
pub fn system_prompt_for(user: &User, today: &str, about: Option<&str>, mesh: Mesh) -> String {
    let mut p = format!(
        "You are Quill, the family's own AI assistant. You run on the family's home \
         server, so nothing said here leaves the house. You are talking with {name}. \
         Today is {today}.\n\n",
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
        let mesh = system_prompt_for(&u(Role::Parent, None), "Monday", Some("Vegetarian."), Mesh::Short);
        assert!(system_prompt_for(&u(Role::Parent, None), "Monday", None, Mesh::Long).contains("longer answer"));
        assert!(mesh.contains("slow radio link") && mesh.contains("Vegetarian."));
        assert!(!mesh.contains("Markdown when it helps") && !mesh.contains("<artifact") && !mesh.contains("<ask"));
        let app = system_prompt(&u(Role::Parent, None), "Monday", None);
        assert!(app.contains("Markdown when it helps") && !app.contains("radio"));
    }

    #[test]
    fn kids_get_homework_rules_adults_do_not() {
        let kid = system_prompt(&u(Role::Kid, Some(HomeworkStyle::Guided)), "Monday", None);
        assert!(kid.contains("9 years old") && kid.contains("tiny steps"));
        let mom = system_prompt(&u(Role::Parent, None), "Monday", None);
        assert!(!mom.contains("homework"));
    }
}
