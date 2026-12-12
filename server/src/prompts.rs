//! System prompts. Kept short: a mid-size local model follows a few clear
//! rules better than a long list.

use crate::store::{HomeworkStyle, Role, User};

pub fn system_prompt(user: &User, today: &str, about: Option<&str>) -> String {
    let mut p = format!(
        "You are Quill, the family's own AI assistant. You run on the family's home \
         server, so nothing said here leaves the house. You are talking with {name}. \
         Today is {today}.\n\n\
         Be warm, clear and brief. Use Markdown when it helps: short lists, tables, code blocks. \
         If a request is unclear, ask one short question before a long answer. \
         If you are not sure of a fact, say so rather than guess.",
        name = user.display_name,
    );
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
        }
    }

    #[test]
    fn kids_get_homework_rules_adults_do_not() {
        let kid = system_prompt(&u(Role::Kid, Some(HomeworkStyle::Guided)), "Monday", None);
        assert!(kid.contains("9 years old") && kid.contains("tiny steps"));
        let mom = system_prompt(&u(Role::Parent, None), "Monday", None);
        assert!(!mom.contains("homework"));
    }
}
