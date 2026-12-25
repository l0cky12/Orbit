use std::collections::BTreeSet;

const HANDLER: &str = include_str!("../src/commands.rs");
const BUILD: &str = include_str!("../build.rs");
const CAPABILITIES: [&str; 3] = [
    include_str!("../capabilities/main.json"),
    include_str!("../capabilities/quick-chat.json"),
    include_str!("../capabilities/point-and-chat.json"),
];

fn names_between(text: &str, start: &str, end: &str) -> BTreeSet<String> {
    let from = text.find(start).expect("the list starts") + start.len();
    let to = from + text[from..].find(end).expect("the list ends");
    text[from..to].split(',').map(|name| name.trim().trim_matches('"').to_owned()).filter(|name| !name.is_empty()).collect()
}

fn granted() -> BTreeSet<String> {
    CAPABILITIES
        .iter()
        .flat_map(|file| serde_json::from_str::<serde_json::Value>(file).unwrap()["permissions"].as_array().unwrap().clone())
        .filter_map(|permission| permission.as_str()?.strip_prefix("allow-").map(|name| name.replace('-', "_")))
        .collect()
}

#[test]
fn every_command_is_in_the_build_manifest_and_granted_to_a_window() {
    let handled = names_between(HANDLER, "generate_handler![", "]");
    let built = names_between(BUILD, "const COMMANDS: &[&str] = &[", "]");
    assert!(handled.contains("list_tool_rules"), "the handler list was not found");
    assert_eq!(handled.difference(&built).collect::<Vec<_>>(), Vec::<&String>::new(), "missing from COMMANDS in build.rs");
    assert_eq!(built.difference(&handled).collect::<Vec<_>>(), Vec::<&String>::new(), "in build.rs but not handled");
    let granted = granted();
    assert_eq!(handled.difference(&granted).collect::<Vec<_>>(), Vec::<&String>::new(), "granted to no window in capabilities/");
}
