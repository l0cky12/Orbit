//! Silero VAD v6.3 for 16 kHz, which tells speech from other sounds. The weights are the file that its authors publish.
//! The network is small enough to run here, so that a call needs no ONNX runtime, which only the offline voices download.

use std::{collections::HashMap, sync::LazyLock};

use serde::Deserialize;

pub(super) const CHUNK: usize = 512;
const CONTEXT: usize = 64;
const WINDOW: usize = 256;
const HOP: usize = 128;
const BINS: usize = WINDOW / 2 + 1;
const HIDDEN: usize = 128;

static NETWORK: LazyLock<Network> = LazyLock::new(|| Network::read(include_bytes!("silero/silero_vad_16k.safetensors")));

struct Tensor {
    shape: Vec<usize>,
    values: Vec<f32>,
}

/// A convolution over three steps in time, with one step of padding on both sides.
struct Convolution {
    /// The weights by step and input, so that the inner loop runs over the outputs.
    weights: Vec<f32>,
    bias: Vec<f32>,
    inputs: usize,
    stride: usize,
}

struct Network {
    /// The transform into frequencies by sample, first all real parts and then all imaginary ones.
    transform: Vec<f32>,
    convolutions: [Convolution; 4],
    from_input: Vec<f32>,
    from_hidden: Vec<f32>,
    gate_bias: Vec<f32>,
    output: Vec<f32>,
    output_bias: f32,
}

/// Turns the rows of a matrix into its columns.
fn transposed(values: &[f32], columns: usize) -> Vec<f32> {
    (0..columns).flat_map(|column| values[column..].iter().step_by(columns).copied()).collect()
}

fn add_scaled(sums: &mut [f32], weights: &[f32], value: f32) {
    for (sum, weight) in sums.iter_mut().zip(weights) {
        *sum += weight * value;
    }
}

/// Multiplies a matrix, stored by input, with a vector.
fn multiply(sums: &mut [f32], weights: &[f32], values: &[f32]) {
    for (weights, value) in weights.chunks_exact(sums.len()).zip(values) {
        add_scaled(sums, weights, *value);
    }
}

fn sigmoid(value: f32) -> f32 {
    1.0 / (1.0 + (-value).exp())
}

impl Network {
    fn read(file: &[u8]) -> Self {
        #[derive(Deserialize)]
        struct Entry {
            shape: Vec<usize>,
            data_offsets: [usize; 2],
        }
        let (length, rest) = file.split_first_chunk::<8>().expect("the weights have a header");
        let (header, data) = rest.split_at(u64::from_le_bytes(*length) as usize);
        let entries: HashMap<String, Entry> = serde_json::from_slice(header).expect("the weights have a valid header");
        let tensor = |name: &str| {
            let Entry { shape, data_offsets: [from, to] } = &entries[name];
            let values = data[*from..*to].as_chunks::<4>().0.iter().map(|bytes| f32::from_le_bytes(*bytes)).collect();
            Tensor { shape: shape.clone(), values }
        };
        let convolution = |name: &str, stride| {
            let Tensor { shape, values } = tensor(&format!("{name}.weight"));
            let [outputs, inputs, width] = shape[..] else { panic!("{name} is not a convolution") };
            let by_input = transposed(&values, inputs * width);
            // From input and step to step and input.
            let places = (0..width).flat_map(|step| (0..inputs).map(move |input| (input * width + step) * outputs));
            let weights = places.flat_map(|at| &by_input[at..at + outputs]).copied().collect();
            Convolution { weights, bias: tensor(&format!("{name}.bias")).values, inputs, stride }
        };
        let input_bias = tensor("lstm_cell.bias_ih").values;
        let hidden_bias = tensor("lstm_cell.bias_hh").values;
        Self {
            transform: transposed(&tensor("stft_conv.weight").values, WINDOW),
            convolutions: [convolution("conv1", 1), convolution("conv2", 2), convolution("conv3", 2), convolution("conv4", 1)],
            from_input: transposed(&tensor("lstm_cell.weight_ih").values, HIDDEN),
            from_hidden: transposed(&tensor("lstm_cell.weight_hh").values, HIDDEN),
            gate_bias: input_bias.iter().zip(&hidden_bias).map(|(input, hidden)| input + hidden).collect(),
            output: tensor("final_conv.weight").values,
            output_bias: tensor("final_conv.bias").values[0],
        }
    }
}

impl Convolution {
    /// `steps` holds the inputs of each step in time.
    fn run(&self, steps: &[Vec<f32>]) -> Vec<Vec<f32>> {
        let outputs = self.bias.len();
        (0..steps.len())
            .step_by(self.stride)
            .map(|at| {
                let mut sums = self.bias.clone();
                for (step, weights) in self.weights.chunks_exact(self.inputs * outputs).enumerate() {
                    if let Some(values) = (at + step).checked_sub(1).and_then(|from| steps.get(from)) {
                        multiply(&mut sums, weights, values);
                    }
                }
                sums.iter_mut().for_each(|sum| *sum = sum.max(0.0));
                sums
            })
            .collect()
    }
}

/// Listens to one microphone. What it heard before changes what it makes of the next chunk.
pub(super) struct Silero {
    context: [f32; CONTEXT],
    hidden: [f32; HIDDEN],
    cell: [f32; HIDDEN],
}

impl Default for Silero {
    fn default() -> Self {
        Self { context: [0.0; CONTEXT], hidden: [0.0; HIDDEN], cell: [0.0; HIDDEN] }
    }
}

impl Silero {
    /// How likely it is that this chunk holds speech, from 0 to 1.
    pub(super) fn speech(&mut self, chunk: &[f32; CHUNK]) -> f32 {
        let network = &*NETWORK;
        let mut samples = [&self.context[..], chunk].concat();
        self.context.copy_from_slice(&chunk[CHUNK - CONTEXT..]);
        let end = samples.len() - 1;
        samples.extend_from_within(end - CONTEXT..end);
        samples[end + 1..].reverse();

        let mut steps: Vec<Vec<f32>> = (0..=samples.len() - WINDOW)
            .step_by(HOP)
            .map(|from| {
                let mut parts = [0.0; 2 * BINS];
                multiply(&mut parts, &network.transform, &samples[from..from + WINDOW]);
                let (real, imaginary) = parts.split_at(BINS);
                real.iter().zip(imaginary).map(|(real, imaginary)| real.hypot(*imaginary)).collect()
            })
            .collect();
        for convolution in &network.convolutions {
            steps = convolution.run(&steps);
        }

        let mut gates = network.gate_bias.clone();
        multiply(&mut gates, &network.from_input, &steps[0]);
        multiply(&mut gates, &network.from_hidden, &self.hidden);
        for at in 0..HIDDEN {
            let [input, forget, fresh, output] = [0, 1, 2, 3].map(|gate| gates[gate * HIDDEN + at]);
            self.cell[at] = sigmoid(forget) * self.cell[at] + sigmoid(input) * fresh.tanh();
            self.hidden[at] = sigmoid(output) * self.cell[at].tanh();
        }
        let sum: f32 = network.output.iter().zip(&self.hidden).map(|(weight, hidden)| weight * hidden.max(0.0)).sum();
        sigmoid(sum + network.output_bias)
    }
}
