use crate::model::CloudProvider;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum AuvError {
    #[error("[AUTH_REQUIRED:{provider:?}] {message}")]
    AuthRequired {
        provider: CloudProvider,
        message: String,
    },

    #[error("网络请求失败: {0}")]
    Network(String),

    #[error("数据解析失败: {0}")]
    Parse(String),

    #[error("{0}")]
    ShareDead(String),

    #[error("{0}")]
    Other(String),
}

impl AuvError {
    pub fn auth_required(provider: CloudProvider, message: impl Into<String>) -> Self {
        Self::AuthRequired {
            provider,
            message: message.into(),
        }
    }

    pub fn other(message: impl Into<String>) -> Self {
        Self::Other(message.into())
    }
}

pub type AuvResult<T> = Result<T, AuvError>;
