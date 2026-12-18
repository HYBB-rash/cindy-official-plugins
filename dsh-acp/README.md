# DeepSeek Harness

Install DeepSeek Harness in **Plugins → Marketplace** on Cindy 0.1.143 or later. Open the plugin settings to check or install `dsh` and configure your DeepSeek API key. If a `dsh` you installed yourself is not found automatically, paste its path (from `which dsh`, or `where dsh` on Windows) into **dsh location** in the settings. Select DeepSeek Harness in the model picker to run a task. When a Cindy host model (for example a Magpie model) supports the OpenAI Responses or OpenAI Chat protocol, DeepSeek Harness can also be chosen as that model's execution engine, routing model calls through Cindy's model provider. Remote execution and sharing require a host with plugin engine sharing support.

[Original source and CLI documentation](https://github.com/makecindy/cindy-dsh-plugin/tree/5914993db61302cb7392abec5d08cc26161b515c)
