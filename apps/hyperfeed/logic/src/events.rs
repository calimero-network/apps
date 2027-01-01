//! [`Event`] as it is written: borrowed, so emitting one copies nothing.

use crate::Event;

/// What the methods emit, borrowed from what they hold; [`Event`] is what goes
/// on the wire. v1's `Event<'a>`, kept so each emit reads as it did.
pub enum Ev<'a> {
    AiChanged,
    ActionRecorded {
        id: &'a str,
        status: &'a str,
    },
    ActionChanged {
        id: &'a str,
        status: &'a str,
    },
    NotificationRecorded {
        id: &'a str,
    },
    NotificationChanged {
        id: &'a str,
        status: &'a str,
    },
    NotificationsSeen {
        count: u32,
    },
    SettingsChanged,
    MessagePosted {
        id: &'a str,
        chain: &'a str,
        from: &'a str,
    },
    MessageChanged {
        id: &'a str,
        status: &'a str,
    },
    LensChanged {
        app: &'a str,
        status: &'a str,
    },
    ActionsChanged {
        app: &'a str,
        status: &'a str,
    },
    ArchiveChanged {
        count: u32,
    },
    StopRequested {
        id: &'a str,
    },
    WatchChanged {
        id: &'a str,
        chain: &'a str,
        status: &'a str,
    },
    ChainLeaseChanged {
        chain: &'a str,
    },
    CheckpointChanged {
        chain: &'a str,
    },
    PrChanged {
        key: &'a str,
    },
    MemosChanged {
        count: u32,
    },
    MemosCleared,
    LinksChanged {
        chain: &'a str,
    },
    PushChanged,
    SituationChanged {
        chain: &'a str,
    },
    AutorunChanged {
        id: &'a str,
        status: &'a str,
    },
}

impl From<Ev<'_>> for Event {
    fn from(e: Ev<'_>) -> Self {
        match e {
            Ev::ActionRecorded { id, status } => Event::ActionRecorded {
                id: id.to_owned(),
                status: status.to_owned(),
            },
            Ev::ActionChanged { id, status } => Event::ActionChanged {
                id: id.to_owned(),
                status: status.to_owned(),
            },
            Ev::NotificationRecorded { id } => Event::NotificationRecorded { id: id.to_owned() },
            Ev::NotificationChanged { id, status } => Event::NotificationChanged {
                id: id.to_owned(),
                status: status.to_owned(),
            },
            Ev::NotificationsSeen { count } => Event::NotificationsSeen { count },
            Ev::AiChanged => Event::AiChanged,
            Ev::SettingsChanged => Event::SettingsChanged,
            Ev::MessagePosted { id, chain, from } => Event::MessagePosted {
                id: id.to_owned(),
                chain: chain.to_owned(),
                from: from.to_owned(),
            },
            Ev::MessageChanged { id, status } => Event::MessageChanged {
                id: id.to_owned(),
                status: status.to_owned(),
            },
            Ev::LensChanged { app, status } => Event::LensChanged {
                app: app.to_owned(),
                status: status.to_owned(),
            },
            Ev::ActionsChanged { app, status } => Event::ActionsChanged {
                app: app.to_owned(),
                status: status.to_owned(),
            },
            Ev::ArchiveChanged { count } => Event::ArchiveChanged { count },
            Ev::StopRequested { id } => Event::StopRequested { id: id.to_owned() },
            Ev::WatchChanged { id, chain, status } => Event::WatchChanged {
                id: id.to_owned(),
                chain: chain.to_owned(),
                status: status.to_owned(),
            },
            Ev::ChainLeaseChanged { chain } => Event::ChainLeaseChanged {
                chain: chain.to_owned(),
            },
            Ev::CheckpointChanged { chain } => Event::CheckpointChanged {
                chain: chain.to_owned(),
            },
            Ev::PrChanged { key } => Event::PrChanged {
                key: key.to_owned(),
            },
            Ev::MemosChanged { count } => Event::MemosChanged { count },
            Ev::MemosCleared => Event::MemosCleared,
            Ev::LinksChanged { chain } => Event::LinksChanged {
                chain: chain.to_owned(),
            },
            Ev::PushChanged => Event::PushChanged,
            Ev::SituationChanged { chain } => Event::SituationChanged {
                chain: chain.to_owned(),
            },
            Ev::AutorunChanged { id, status } => Event::AutorunChanged {
                id: id.to_owned(),
                status: status.to_owned(),
            },
        }
    }
}
